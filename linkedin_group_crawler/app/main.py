"""FastAPI application entrypoint (hot-reloaded 2026-10-03 TargetInstance Fallback)."""

from __future__ import annotations

import os
import sys
import asyncio
import signal

if sys.platform == "win32":
    # Force UTF-8 on Windows console to avoid cp1252 encode errors when logging
    # Vietnamese text and emojis (e.g., 'UnicodeEncodeError: charmap codec can't
    # encode character \u1ec7'). Must run before any logging is configured.
    for _stream_name in ("stdout", "stderr"):
        _stream = getattr(sys, _stream_name, None)
        if _stream is not None and hasattr(_stream, "reconfigure"):
            try:
                _stream.reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass
    try:
        asyncio.set_event_loop_policy(asyncio.WindowsProactorEventLoopPolicy())
    except AttributeError:
        pass
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from app.modules.linkedin.router import linkedin_app_router, router
from app.modules.linkedin.schemas.response_models import BaseResponse
from app.core.config import settings
from app.modules.facebook.src.modules.api_router.index import api_router
from app.modules.all_platform.router import all_platform_router
from app.core.playwright_browser_pool import (
    shutdown_playwright_pool,
    warmup_playwright_pool,
)
from app.core.utils.file_utils import ensure_directory
from app.core.logger import get_logger, setup_logging


setup_logging()
logger = get_logger(__name__)

ensure_directory(settings.raw_data_dir)
ensure_directory(settings.output_data_dir)
ensure_directory(settings.state_path.parent)
ensure_directory(settings.session_storage_dir)


@asynccontextmanager
async def lifespan(_: FastAPI):
    warmup_task: asyncio.Task[None] | None = None
    zca_listeners_task: asyncio.Task[None] | None = None
    zalo_forward_task: asyncio.Task[None] | None = None
    zalo_automation_task: asyncio.Task[None] | None = None
    zalo_push_task: asyncio.Task[None] | None = None
    zalo_bot_task: asyncio.Task[None] | None = None
    public_4g_startup_task: asyncio.Task[None] | None = None
    messenger_bridge_startup_task: asyncio.Task[None] | None = None
    email_imap_scheduler = None
    # An toàn khi chạy dev/local: đặt env DISABLE_SCHEDULER=1 để KHÔNG bật scheduler tự cào
    # (tránh cào bằng acc production khi dev). Production không set -> chạy như cũ.
    import os as _os
    if _os.getenv("DISABLE_SCHEDULER", "").strip() in ("1", "true", "True"):
        logger.warning("DISABLE_SCHEDULER enabled -> not starting legacy schedulers.")
        if (
            _os.getenv("ENABLE_PUBLIC_4G_24H_STANDALONE", "").strip().lower() in ("1", "true", "yes")
            and _os.getenv("DISABLE_ALL_PLATFORM_CRAWL_24H", "").strip().lower() not in ("1", "true", "yes")
        ):
            async def _boot_public_4g_24h_standalone() -> None:
                try:
                    await asyncio.sleep(5)
                    from app.modules.all_platform.services.public_4g_crawler_service import (
                        public_crawl_orchestrator,
                    )
                    await public_crawl_orchestrator.maybe_trigger_scheduled_run(trigger_source="startup")
                except asyncio.CancelledError:
                    pass
                except Exception:
                    logger.exception("[PUBLIC-4G] Standalone startup auto-resume 24/24 failed")

            public_4g_startup_task = asyncio.create_task(_boot_public_4g_24h_standalone())
    else:
        if _os.getenv("DISABLE_COMMENT_SCHEDULER", "").strip() not in ("1", "true", "True"):
            try:
                from app.modules.all_platform.jobs.scheduled_comment_job import setup_scheduled_comment_job
                setup_scheduled_comment_job()
                logger.info("Scheduled comment job started")
            except Exception:
                logger.exception("Failed to start scheduled comment job")
        try:
            # setup_all_platform_jobs() tự đọc DISABLE_ALL_PLATFORM_CRAWL_24H để BỎ QUA riêng
            # job cào 24h Playwright (job từng làm nghẽn API login -- xem commit 6556153,
            # "fix: disable 24h crawler scheduler ... to prevent blocking login API"). Bật lại
            # ở đây chỉ để khôi phục 3 cron bảo trì hàng đợi/pool còn lại (requeue job/acc FB
            # bị treo khi worker VPS crash, backup điểm tuần) -- các cron này chỉ query Supabase
            # qua thread riêng, không đụng Playwright, không phải nguyên nhân gây nghẽn login.
            from app.modules.all_platform.jobs.crawl_24h_job import setup_all_platform_jobs
            setup_all_platform_jobs()
            logger.info("All-platform maintenance scheduler started (24h Facebook crawl stays gated by DISABLE_ALL_PLATFORM_CRAWL_24H)")
            if _os.getenv("DISABLE_ALL_PLATFORM_CRAWL_24H", "").strip().lower() not in ("1", "true", "yes"):
                async def _boot_public_4g_24h() -> None:
                    try:
                        await asyncio.sleep(5)
                        from app.modules.all_platform.services.public_4g_crawler_service import (
                            public_crawl_orchestrator,
                        )
                        await public_crawl_orchestrator.maybe_trigger_scheduled_run(trigger_source="startup")
                    except asyncio.CancelledError:
                        pass
                    except Exception:
                        logger.exception("[PUBLIC-4G] Startup auto-resume 24/24 failed")

                public_4g_startup_task = asyncio.create_task(_boot_public_4g_24h())
        except Exception:
            logger.exception("Failed to start all-platform maintenance scheduler")
        try:
            # MSC → CRM product sync (migration 175): cron 1 lan/ngay, goi dung
            # msc_sync_service.run_sync nhu button manual. Gate: DISABLE_MSC_SYNC;
            # khong them job neu MSC_API_BASE_URL chua cau hinh (xem jobs/msc_sync_job.py).
            from app.modules.all_platform.jobs.msc_sync_job import setup_msc_sync_job
            setup_msc_sync_job()
            logger.info("MSC product sync scheduler setup finished")
        except Exception:
            logger.exception("Failed to start MSC product sync scheduler")

        try:
            from app.modules.all_platform.jobs.kpi_snapshot_job import setup_kpi_snapshot_job
            setup_kpi_snapshot_job()
            logger.info("KPI weekly snapshot scheduler setup finished")
        except Exception:
            logger.exception("Failed to start KPI weekly snapshot scheduler")

        try:
            from app.modules.all_platform.jobs.contract_drive_sync_job import (
                setup_contract_drive_sync_worker,
            )

            setup_contract_drive_sync_worker()
            logger.info("Contract Drive sync worker setup finished")
        except Exception:
            logger.exception("Failed to start Contract Drive sync worker")

        try:
            from app.modules.all_platform.jobs.contract_edit_forcesave_job import (
                setup_contract_edit_forcesave_worker,
            )

            setup_contract_edit_forcesave_worker()
            logger.info("Word Editor forcesave worker setup finished")
        except Exception:
            logger.exception("Failed to start Word Editor forcesave worker")

    # Email ingestion has its own explicit gate. It is intentionally independent
    # from DISABLE_SCHEDULER (which protects crawler jobs in local/dev), so a Dev
    # stack can receive mail only when EMAIL_IMAP_SYNC_ENABLED=1 is provided.
    try:
        from app.modules.all_platform.jobs.email_imap_sync_job import (
            setup_email_imap_sync_worker,
        )

        email_imap_scheduler = setup_email_imap_sync_worker()
    except Exception:
        logger.exception("Failed to start Email IMAP sync worker")
    async def _warmup_background() -> None:
        try:
            await asyncio.to_thread(warmup_playwright_pool)
            logger.info("Playwright pool warmup finished")
        except Exception:
            logger.exception(
                "Playwright warmup failed — /health vẫn OK; sẽ thử lại khi có request",
            )

    if settings.playwright_warmup_on_startup:
        warmup_task = asyncio.create_task(_warmup_background())

    # ── Auto-start ZCA persistent listeners cho mọi user đã có auth trong disk ──
    # Không có hook này thì listener chỉ được start khi user mới login QR.
    # Khi BE restart hoặc restore session cũ, listener không tự chạy → không có
    # realtime push. Chạy nền (background) để không block startup.
    async def _start_zca_listeners_background() -> None:
        try:
            from app.modules.all_platform.zalo.services.zca_persistent_listener import (
                start_persisted_listeners,
            )
            await start_persisted_listeners()
            logger.info("ZCA persistent listeners auto-start finished")
        except Exception:
            logger.exception(
                "ZCA persistent listeners auto-start failed — sẽ thử lại khi user login lại",
            )


    if _os.getenv("DISABLE_ZCA_LISTENERS", "").strip().lower() in {"1", "true", "yes"}:
        logger.warning("DISABLE_ZCA_LISTENERS enabled -> not auto-starting ZCA persistent listeners.")
    else:
        zca_listeners_task = asyncio.create_task(_start_zca_listeners_background())

    # ── Auto-start lại các Telegram client (Telethon) đã connected trước khi BE
    # restart — cùng lý do với ZCA listeners ở trên (không có hook này thì mất realtime
    # cho tới khi ai đó chủ động mở lại trang Telegram Chat).
    async def _start_telegram_clients_background() -> None:
        try:
            from app.modules.all_platform.telegram.services.client_manager import start_persisted_clients
            await start_persisted_clients()
            logger.info("Telegram persistent clients auto-start finished")
        except Exception:
            logger.exception("Telegram persistent clients auto-start failed — sẽ thử lại khi user kết nối lại")

    telegram_clients_task: asyncio.Task[None] | None = None
    if _os.getenv("DISABLE_TELEGRAM_LISTENERS", "").strip().lower() in {"1", "true", "yes"}:
        logger.warning("DISABLE_TELEGRAM_LISTENERS enabled -> not auto-starting Telegram clients.")
    else:
        telegram_clients_task = asyncio.create_task(_start_telegram_clients_background())

    # ── Auto-start lại các WhatsApp Baileys Multi-Device bridges đã connected ──
    async def _start_whatsapp_bridges_background() -> None:
        try:
            from app.modules.all_platform.whatsapp import start_persisted_bridges
            await start_persisted_bridges()
            logger.info("WhatsApp persistent bridges auto-start finished")
        except Exception:
            logger.exception("WhatsApp persistent bridges auto-start failed — sẽ thử lại khi user kết nối lại")

    whatsapp_bridges_task: asyncio.Task[None] | None = None
    if _os.getenv("DISABLE_WHATSAPP_BRIDGES", "").strip().lower() in {"1", "true", "yes"}:
        logger.warning("DISABLE_WHATSAPP_BRIDGES enabled -> not auto-starting WhatsApp bridges.")
    else:
        whatsapp_bridges_task = asyncio.create_task(_start_whatsapp_bridges_background())

    # ── Zalo tập trung: 3 background tick loop (forward engine / bulk-send+campaigns /
    # web push) — dịch từ 3 worker Node.js riêng của guide sang asyncio task cùng
    # process, giống pattern zca_listeners_task ở trên. Mỗi task tự bắt Exception
    # trong tick của nó (không để 1 lỗi tick làm chết cả loop).
    async def _tick_loop(name: str, tick_fn, interval_ms_env: str, default_ms: int) -> None:
        interval_s = max(1.0, int(_os.getenv(interval_ms_env, str(default_ms))) / 1000)
        while True:
            try:
                await tick_fn()
            except Exception:
                logger.exception(f"[{name}] tick loop error")
            await asyncio.sleep(interval_s)

    if _os.getenv("DISABLE_ZALO_FORWARD_ENGINE", "").strip().lower() in {"1", "true", "yes"}:
        logger.warning("DISABLE_ZALO_FORWARD_ENGINE enabled -> not starting forward engine.")
    else:
        from app.modules.all_platform.zalo.services.forward_engine import run_forward_tick
        zalo_forward_task = asyncio.create_task(_tick_loop("zalo-forward", run_forward_tick, "FORWARD_POLL_INTERVAL_MS", 3000))

    if _os.getenv("DISABLE_ZALO_AUTOMATION_WORKER", "").strip().lower() in {"1", "true", "yes"}:
        logger.warning("DISABLE_ZALO_AUTOMATION_WORKER enabled -> not starting bulk-send/campaigns worker.")
    else:
        from app.modules.all_platform.zalo.services.automation_worker import run_automation_tick
        zalo_automation_task = asyncio.create_task(_tick_loop("zalo-automation", run_automation_tick, "AUTOMATION_TICK_INTERVAL_MS", 5000))

    if _os.getenv("DISABLE_ZALO_PUSH_NOTIFIER", "").strip().lower() in {"1", "true", "yes"}:
        logger.warning("DISABLE_ZALO_PUSH_NOTIFIER enabled -> not starting push notifier.")
    else:
        from app.modules.all_platform.zalo.services.push_notifier import run_push_tick
        zalo_push_task = asyncio.create_task(_tick_loop("zalo-push", run_push_tick, "PUSH_POLL_INTERVAL_MS", 4000))

    if _os.getenv("DISABLE_ZALO_CHATWOOT_BRIDGE", "1").strip().lower() in {"1", "true", "yes"}:
        logger.warning("DISABLE_ZALO_CHATWOOT_BRIDGE enabled -> not starting Zalo -> Chatwoot bridge.")
    else:
        from app.modules.all_platform.zalo.services.zalo_chatwoot_bridge import run_bridge_tick
        zalo_bot_task = asyncio.create_task(_tick_loop("zalo-chatwoot-bridge", run_bridge_tick, "ZALO_BOT_POLL_INTERVAL_MS", 3000))

    async def _reconnect_messenger_bridge_accounts_background() -> None:
        try:
            from app.modules.facebook.src.modules.messenger.services import bridge_client
            if not bridge_client.is_enabled():
                return
            from app.core.supabase_client import get_supabase_client

            def _sync_reconnect() -> None:
                sb = get_supabase_client()
                res = (
                    sb.table("fb_messenger_accounts")
                    .select("id, fb_user_id, cookie, user_agent, proxy_url")
                    .eq("is_active", True)
                    .execute()
                )
                for row in res.data or []:
                    acc_id = str(row.get("id") or "").strip()
                    fb_uid = str(row.get("fb_user_id") or "").strip()
                    cookie_val = str(row.get("cookie") or "").strip()
                    if not acc_id or not fb_uid or not cookie_val:
                        continue
                    try:
                        bridge_client.connect(
                            account_id=acc_id,
                            fb_user_id=fb_uid,
                            cookie=cookie_val,
                            user_agent=row.get("user_agent"),
                            proxy_url=row.get("proxy_url"),
                        )
                    except Exception:
                        logger.exception(
                            "Failed to reconnect messenger account %s to bridge", acc_id
                        )

            await asyncio.to_thread(_sync_reconnect)
            logger.info("Messenger bridge active accounts auto-reconnect finished")
        except Exception:
            logger.exception("Messenger bridge startup reconnect failed")

    try:
        from app.modules.facebook.src.modules.messenger.services import bridge_client as _bridge_client
        if _bridge_client.is_enabled():
            messenger_bridge_startup_task = asyncio.create_task(
                _reconnect_messenger_bridge_accounts_background()
            )
    except Exception:
        logger.exception("Failed to schedule messenger bridge startup task")

    try:
        yield
    finally:
        if email_imap_scheduler is not None:
            try:
                email_imap_scheduler.shutdown(wait=False)
            except Exception:
                logger.exception("Email IMAP sync worker shutdown failed")
        for task in (
            zalo_forward_task,
            zalo_automation_task,
            zalo_push_task,
            zalo_bot_task,
            public_4g_startup_task,
            messenger_bridge_startup_task,
        ):
            if task is not None and not task.done():
                task.cancel()
                try:
                    await task
                except asyncio.CancelledError:
                    pass
        try:
            from app.modules.all_platform.zalo.services.forward_engine import flush_all_pending_image_batches
            await asyncio.wait_for(flush_all_pending_image_batches(), timeout=8.0)
        except Exception:
            logger.exception("Zalo forward engine: flush pending image batches on shutdown failed")
        if warmup_task is not None and not warmup_task.done():
            warmup_task.cancel()
            try:
                await warmup_task
            except asyncio.CancelledError:
                pass
        if zca_listeners_task is not None and not zca_listeners_task.done():
            zca_listeners_task.cancel()
            try:
                await zca_listeners_task
            except asyncio.CancelledError:
                pass
        try:
            from app.modules.all_platform.zalo.services.zca_persistent_listener import (
                shutdown_persistent_listeners,
            )
            await shutdown_persistent_listeners()
        except Exception:
            logger.exception("ZCA persistent listeners shutdown failed")
        if telegram_clients_task is not None and not telegram_clients_task.done():
            telegram_clients_task.cancel()
            try:
                await telegram_clients_task
            except asyncio.CancelledError:
                pass
        try:
            from app.modules.all_platform.telegram.services.client_manager import shutdown_all as shutdown_telegram_clients
            await shutdown_telegram_clients()
        except Exception:
            logger.exception("Telegram clients shutdown failed")
        if whatsapp_bridges_task is not None and not whatsapp_bridges_task.done():
            whatsapp_bridges_task.cancel()
            try:
                await whatsapp_bridges_task
            except asyncio.CancelledError:
                pass
        try:
            from app.modules.all_platform.whatsapp import shutdown_all_bridges
            await shutdown_all_bridges()
        except Exception:
            logger.exception("WhatsApp bridges shutdown failed")
        await asyncio.to_thread(shutdown_playwright_pool)


app = FastAPI(
    title="Seeding App API",
    version="1.0.0",
    description="All-Platform Seeding & Social Media Automation API",
    lifespan=lifespan,
)


def _register_graceful_signal_handlers() -> None:
    """Register SIGTERM/SIGINT handlers so prod (Docker / systemd / VM) shuts
    down cleanly. Skipped when ``--reload`` is active (uvicorn already
    installs its own handlers; running both causes double-shutdown races
    that kill in-flight requests on VM).
    """
    if os.getenv("UVICORN_RELOAD", "").strip().lower() in {"1", "true", "yes"}:
        return

    def _graceful_exit(signum, frame):  # noqa: ARG001 — signal handler signature
        logger.info(
            "Received signal %s — initiating graceful shutdown "
            "(finish in-flight requests, then exit).", signum,
        )

    try:
        signal.signal(signal.SIGTERM, _graceful_exit)
    except (ValueError, OSError):
        # Not main thread, or platform doesn't support — ignore on VM
        pass
    try:
        # On Windows, SIGINT = Ctrl+C in the console; only register when in main thread.
        if sys.platform != "win32" or signal.getsignal(signal.SIGINT) == signal.SIG_DFL:
            signal.signal(signal.SIGINT, _graceful_exit)
    except (ValueError, OSError):
        pass


_register_graceful_signal_handlers()


@app.middleware("http")
async def handle_cors_middleware(request: Request, call_next):
    origin = request.headers.get("origin", "")

    # Allow Chrome extension origin, known frontend origins, and Facebook origins
    allowed_origins = {
        "chrome-extension://" + origin.replace("chrome-extension://", "").split("/")[0]
        if origin.startswith("chrome-extension://") else "",
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "http://localhost:3001",
        "http://127.0.0.1:3001",
        "http://localhost:3002",
        "http://127.0.0.1:3002",
        "http://localhost:3003",
        "http://127.0.0.1:3003",
        "http://localhost:8080",
        "http://127.0.0.1:8080",
        "http://localhost:8000",
        "http://127.0.0.1:8000",
        "https://seeding.markeeai.com",
        "https://seeding.markee.vn",
        "https://facebook.com",
        "https://www.facebook.com",
        "https://web.facebook.com",
        "https://m.facebook.com",
        "https://touch.facebook.com",
    }
    # Thêm origin từ env CORS_ORIGINS (ngăn cách dấu phẩy) — cho phép cấu hình domain deploy
    # mà không hardcode vào code (vd seeding.zenithglobal.dev khi chạy bản demo).
    import os as _os
    for _o in (_os.getenv("CORS_ORIGINS", "") or "").split(","):
        _o = _o.strip()
        if _o:
            allowed_origins.add(_o)

    is_allowed = (
        origin in allowed_origins
        or origin.startswith("chrome-extension://")
        or origin.endswith(".facebook.com")
        or origin == "https://facebook.com"
    )

    if request.method == "OPTIONS":
        response = Response(status_code=200)
        if is_allowed and origin:
            response.headers["Access-Control-Allow-Origin"] = origin
            response.headers["Access-Control-Allow-Credentials"] = "true"
        else:
            response.headers["Access-Control-Allow-Origin"] = origin or "*"
        response.headers["Access-Control-Allow-Methods"] = "POST, GET, OPTIONS, PUT, DELETE, PATCH"
        response.headers["Access-Control-Allow-Headers"] = "Content-Type, x-api-key, Authorization, X-User-ID, X-Session-ID, X-Zalo-Worker-ID, X-Caller-Email, Idempotency-Key"
        return response

    response = await call_next(request)

    # Set CORS headers for actual responses
    if origin:
        if is_allowed:
            response.headers["Access-Control-Allow-Origin"] = origin
            response.headers["Access-Control-Allow-Credentials"] = "true"
        else:
            response.headers["Access-Control-Allow-Origin"] = origin

    # Connection-resilience hints for browsers / proxies on VM environments.
    # These help prevent the client from prematurely tearing down the
    # socket when Supabase calls take a few seconds (especially cold calls).
    response.headers.setdefault("Keep-Alive", "timeout=30, max=100")
    response.headers.setdefault("X-Connection-Mode", "persistent")

    return response

@app.get("/health", response_model=BaseResponse)
def root_health() -> BaseResponse:
    """Root health check for DevOps/Docker infrastructure."""
    return BaseResponse(success=True, message="Service is healthy")


@app.get("/debug/instance", response_model=BaseResponse)
def debug_instance(request: Request) -> BaseResponse:
    """Local/debug endpoint to verify which CRM tenant this backend serves."""
    return BaseResponse(
        success=True,
        message="CRM instance debug",
        data={
            "host_header": (request.headers.get("host") or "").split(":")[0].strip().lower(),
            "runtime_instance": settings.crm_instance,
            "default_crm_instance": settings.crm_instance,
        },
    )



@app.exception_handler(RequestValidationError)
async def request_validation_exception_handler(_, exc: RequestValidationError) -> JSONResponse:
    """Return validation errors in the app's common response envelope."""

    error_messages: list[str] = []
    for item in exc.errors():
        location = " -> ".join(str(part) for part in item.get("loc", []))
        message = item.get("msg", "Invalid request")
        error_messages.append(f"{location}: {message}")

    return JSONResponse(
        status_code=422,
        content={
            "success": False,
            "message": "Invalid request body",
            "data": {"errors": error_messages},
        },
    )


@app.exception_handler(Exception)
async def unhandled_exception_handler(_, exc: Exception) -> JSONResponse:
    """Safety net cho loi chua bat: FastAPI/Starlette tu uu tien handler cu
    the hon (HTTPException/RequestValidationError da dang ky o tren) truoc
    khi roi xuong day, nen handler nay CHI nhan cac exception thuc su chua
    bat o dau ca. BUG THAT DA GAP: 1 so call site Supabase (auth, quote,
    project, members...) goi `.execute()` truc tiep, khong qua wrapper
    `execute_supabase_query()` - khi PostgREST self-host tra ve 502/503/504
    (OpenResty/Kong gap su co), `postgrest.exceptions.APIError` thoat nguyen
    dang (dict Python: `{'message': 'JSON could not be generated', 'code':
    502, ...}`) toi tan response cho FE neu co code nao do lam `str(exc)`.
    Bat toan bo o day de KHONG bao gio lo raw dict/HTML nhu vay ra ngoai."""
    from app.core.supabase_client import (
        friendly_supabase_error_message,
        is_transient_supabase_error,
    )

    logger.exception("Unhandled exception: %s", exc)
    if is_transient_supabase_error(exc):
        return JSONResponse(
            status_code=503,
            content={
                "success": False,
                "message": friendly_supabase_error_message(exc),
                "data": None,
            },
        )
    return JSONResponse(
        status_code=500,
        content={
            "success": False,
            "message": "Đã có lỗi xảy ra, vui lòng thử lại.",
            "data": None,
        },
    )


app.include_router(router)
app.include_router(linkedin_app_router)
app.include_router(api_router, prefix="/facebook/api/v1")
app.include_router(all_platform_router, prefix="/api/all-platform")

# OnlyOffice loads plugin assets from the public CRM origin in the browser.
from fastapi.staticfiles import StaticFiles

_onlyoffice_plugin_dir = os.path.join(
    os.path.dirname(__file__), "..", "static", "onlyoffice_plugin",
)


@app.get("/api/onlyoffice-plugin/config.json")
def onlyoffice_plugin_config() -> dict:
    base = f"{settings.crm_public_url}/api/onlyoffice-plugin/"
    return {
        "name": "Markee Contract Editor Bridge",
        "guid": "asc.{B7E4C9F1-6A2D-4E3B-8C5A-1F9D2E8B4C7A}",
        "baseUrl": base,
        "variations": [{
            "description": "Markee Contract Editor Bridge",
            "url": "index.html",
            "icons": [],
            "isViewer": False,
            "EditorsSupport": ["word"],
            "isVisual": False,
            "initDataType": "none",
            "initData": "",
            "buttons": [],
        }],
    }


app.mount(
    "/api/onlyoffice-plugin",
    StaticFiles(directory=_onlyoffice_plugin_dir),
    name="onlyoffice-plugin-assets",
)

# WebSocket đã được chuyển vào all_platform_router

