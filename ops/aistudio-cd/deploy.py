"""Local AI Studio controller. Sessions stay on the machine, outside the Git checkout."""
from __future__ import annotations

import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import sys
import time
import shutil
import subprocess
from urllib.parse import urlparse
from urllib.request import Request, urlopen


class DeployError(RuntimeError):
    pass


def revision_guard(repository, expected_sha):
    if not expected_sha:
        return
    if not re.fullmatch(r'[0-9a-fA-F]{40}', expected_sha):
        raise DeployError('Expected SHA must be a full 40-character Git commit ID.')
    headers = {'Accept': 'application/vnd.github+json', 'User-Agent':'MiniQuiz-local-CD'}
    token = os.environ.get('GH_TOKEN')
    if token:
        headers['Authorization'] = 'Bearer ' + token
    request = Request('https://api.github.com/repos/' + repository + '/git/ref/heads/main', headers=headers)
    with urlopen(request, timeout=20) as response:
        actual = json.load(response)['object']['sha']
    if actual != expected_sha:
        raise DeployError('Main changed after this CI run. Stop and let the newer revision finish CI first.')


def load_config(filename):
    path = Path(filename).resolve()
    config = json.loads(path.read_text(encoding="utf-8-sig"))
    parsed = urlparse(config.get("project_url", ""))
    if (parsed.scheme != "https" or parsed.hostname != "aistudio.google.com"
            or parsed.username or parsed.password or not parsed.path.startswith(("/apps/", "/app/apps/"))
            or "REPLACE" in parsed.path):
        raise DeployError("Set project_url to the actual HTTPS Google AI Studio project URL.")
    profile = Path(config["profile_dir"]).resolve()
    normal = str(profile).replace("\\", "/").lower()
    if "/google/chrome/user data" in normal or "/microsoft/edge/user data" in normal:
        raise DeployError("Chrome does not support automating its regular User Data profile. Use a dedicated profile and sign in to the same Google account.")
    config["profile_dir"] = str(profile)
    config["state_dir"] = str(path.parent)
    return config


@contextmanager
def profile_lock(directory):
    """OS-backed locking releases automatically if the process crashes."""
    root = Path(directory)
    root.mkdir(parents=True, exist_ok=True)
    with (root / "profile.lock").open("a+b") as handle:
        handle.seek(0, 2)
        if handle.tell() == 0:
            handle.write(b"0")
            handle.flush()
        handle.seek(0)
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except (OSError, BlockingIOError) as exc:
            raise DeployError("Another login/deploy process is using this browser profile.") from exc
        try:
            yield
        finally:
            handle.seek(0)
            if os.name == "nt":
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(handle, fcntl.LOCK_UN)


def locate(root, spec):
    if "role" in spec:
        kwargs = {"name": re.compile(spec["name"], re.I)} if spec.get("name") else {}
        return root.get_by_role(spec["role"], **kwargs)
    if "text" in spec:
        return root.get_by_text(spec["text"], exact=True)
    if "text_regex" in spec:
        return root.get_by_text(re.compile(spec["text_regex"], re.I))
    if "css" in spec:
        return root.locator(spec["css"])
    raise DeployError("Unsupported selector configuration.")


def manual_login(config):
    """Bootstrap in ordinary Chrome, without a Playwright/remote-debugging session."""
    candidates = [
        Path(os.environ.get('PROGRAMFILES', r'C:\Program Files')) / 'Google/Chrome/Application/chrome.exe',
        Path(os.environ.get('PROGRAMFILES(X86)', r'C:\Program Files (x86)')) / 'Google/Chrome/Application/chrome.exe',
        Path(os.environ.get('LOCALAPPDATA', str(Path.home()))) / 'Google/Chrome/Application/chrome.exe',
    ]
    executable = next((str(p) for p in candidates if p.is_file()), None) or shutil.which('google-chrome') or shutil.which('chromium')
    if not executable:
        raise DeployError('Google Chrome was not found. Install Chrome before login.')
    process = subprocess.Popen([executable, '--user-data-dir=' + config['profile_dir'],
                                '--no-first-run', '--no-default-browser-check', '--disable-background-mode', config['project_url']])
    input('Chrome is open normally. Sign in as Tuấn Anh Phan, open MiniQuiz, CLOSE this dedicated Chrome window, then press Enter here...')
    try:
        process.wait(timeout=15)
    except subprocess.TimeoutExpired as exc:
        raise DeployError('Close the dedicated Chrome window before starting automation; no profile was force-closed.') from exc
    return {'status': 'manual-login-window-closed', 'verification': 'Run --check to verify the saved session.'}


class Controller:
    def __init__(self, page, config, guard=None):
        self.page, self.config = page, config
        self.selectors = config["selectors"]
        self.events = []
        self.publication_details = {}
        self.guard = guard or (lambda: None)

    def note(self, stage):
        self.events.append(stage)
        print(stage, flush=True)

    def found(self, key, root=None):
        locator = locate(root or self.page, self.selectors[key])
        # Ambiguous controls must never silently choose a potentially destructive target.
        visible = [locator.nth(i) for i in range(locator.count()) if locator.nth(i).is_visible()]
        if len(visible) > 1:
            raise DeployError(f"Ambiguous selector: {key}. Update the local configuration.")
        return visible[0] if visible else None

    def auth_check(self):
        parsed = urlparse(self.page.url)
        if parsed.hostname == "accounts.google.com":
            raise DeployError("Google session expired. Run deploy.py --login with the intended account.")
        expected_path = urlparse(self.config["project_url"]).path.rstrip("/")
        if parsed.hostname != "aistudio.google.com" or parsed.path.rstrip("/") != expected_path:
            raise DeployError("Browser left the configured AI Studio project; deployment stopped.")

    def wait(self, predicate, label, timeout=None):
        started = time.monotonic()
        deadline = started + (timeout or self.config.get("ui_timeout_seconds", 60))
        progress_at = started + 10
        while time.monotonic() < deadline:
            self.auth_check()
            result = predicate()
            if result:
                return result
            if time.monotonic() >= progress_at:
                print(f"Waiting for {label}: {int(time.monotonic() - started)}s", flush=True)
                progress_at = time.monotonic() + 10
            self.page.wait_for_timeout(250)
        raise DeployError("Timed out waiting for " + label + ". No success was assumed.")

    def panel(self):
        return self.found("panel")

    def open_github(self):
        if not self.panel():
            button = self.wait(lambda: self.found("github_open") or self.found("settings_open"), "GitHub/settings control")
            button.click()
        panel = self.wait(self.panel, "settings panel")
        self.wait(lambda: self.found("github_tab", panel), "GitHub tab").click()
        self.wait(lambda: self.found("account", panel), "expected GitHub account")
        self.wait(lambda: panel.get_by_text(self.config["expected_repository"], exact=True).is_visible(), "expected repository")
        self.wait(lambda: panel.get_by_text(self.config.get("expected_branch", "main"), exact=True).is_visible(), "main branch")
        if 'sync_loading' in self.selectors:
            self.wait(lambda: not self.found('sync_loading', panel) and self.sync_state(panel), 'initial GitHub sync check')
        refresh = self.found('sync_refresh', panel) if 'sync_refresh' in self.selectors else None
        if refresh:
            refresh.click()
            self.wait(lambda: not self.found('sync_loading', panel) and self.sync_state(panel), 'fresh GitHub sync check')
            self.note('GitHub sync: fresh status check completed')
        return panel

    def sync_state(self, panel):
        if self.found("conflict", panel):
            raise DeployError("AI Studio reports merge conflicts. Resolve them manually; nothing was overwritten.")
        if self.found("dirty", panel):
            raise DeployError("AI Studio has unpushed edits. Review/push them before enabling automatic pulls.")
        if self.found("clean", panel):
            return "clean"
        button = self.found("pull", panel)
        if button and button.is_enabled():
            return "pull"
        return None

    def synchronize(self, panel):
        self.guard()
        state = self.wait(lambda: self.sync_state(panel), "an explicit sync status")
        if state == "clean":
            self.note("GitHub sync: already up to date")
            return
        self.note("GitHub sync: pulling changes")
        self.found("pull", panel).click()
        # Seeing the Pull button disappear is insufficient: require a clean-status acknowledgement.
        self.wait(lambda: self.sync_state(panel) == "clean", "pull acknowledgement")
        self.guard()
        self.note("GitHub sync: pull acknowledged")

    def publish(self, panel):
        self.wait(lambda: self.found("publish_tab", panel), "Publish tab").click()
        self.wait(lambda: self.found("published", panel), "existing published app")
        if not panel.get_by_role("link", name=urlparse(self.config["expected_public_url"]).hostname, exact=True).is_visible():
            raise DeployError("Published app URL does not match the configured MiniQuiz website.")
        self.wait(lambda: self.found("ready", panel), "publication Ready state")
        def publication_time():
            match = re.search(r'Last published\s*\n([^\n]+)', panel.inner_text())
            if not match:
                return None
            try:
                return datetime.strptime(re.sub(r'\s+', ' ', match.group(1)).strip(), '%b %d, %Y, %I:%M:%S %p')
            except ValueError:
                return None
        before_publication = publication_time()
        if not self.found("unpublished", panel):
            self.note("Publication: no unpublished changes; nothing to republish")
            return "unchanged"
        self.note("Publication: starting republish")
        self.guard()
        self.wait(lambda: self.found("republish", panel), "Republish button").click()
        self.note("Publication: republish clicked; waiting for AI Studio acknowledgement")
        domain_submitted = False
        publication_confirmed = False
        saw_publishing = False
        returned_ready_at = None
        progress_at = time.monotonic()
        refreshed_publication = False
        def complete():
            nonlocal domain_submitted, publication_confirmed, saw_publishing, returned_ready_at, progress_at, refreshed_publication, panel
            domain_button = self.found('domain_continue', panel) if 'domain_continue' in self.selectors else None
            if domain_button:
                if not domain_submitted:
                    hostname = urlparse(self.config['expected_public_url']).hostname
                    inputs = panel.get_by_role('textbox')
                    visible = [inputs.nth(i) for i in range(inputs.count()) if inputs.nth(i).is_visible()]
                    if (not hostname.endswith('.ai.studio') or len(visible) != 1
                            or visible[0].input_value() != hostname[:-len('.ai.studio')]):
                        raise DeployError('Free URL does not match the existing MiniQuiz domain; nothing was changed.')
                    domain_button.click()
                    domain_submitted = True
                    self.note('Publication: existing free domain verified and continued')
                return False
            final_button = self.found('publish_confirm', panel) if 'publish_confirm' in self.selectors else None
            if final_button:
                if not publication_confirmed:
                    hostname = urlparse(self.config['expected_public_url']).hostname
                    if not panel.get_by_text(hostname, exact=True).is_visible():
                        raise DeployError('Final publication domain does not match MiniQuiz; publication stopped.')
                    self.guard()
                    final_button.click()
                    publication_confirmed = True
                    self.note('Publication: final Publish your app confirmation submitted')
                return False
            if self.found("publish_error", panel):
                raise DeployError("AI Studio reported a publication failure.")
            busy = bool(self.found('publish_busy', panel))
            ready = bool(self.found('ready', panel))
            unpublished = bool(self.found('unpublished', panel))
            after_publication = publication_time() if ready else None
            newer_publication = bool(before_publication and after_publication and after_publication > before_publication)
            if saw_publishing and ready and unpublished and not newer_publication and not refreshed_publication:
                self.note('Publication: refreshing the page to read the saved deployment status')
                self.page.reload(wait_until='domcontentloaded', timeout=60000)
                self.auth_check()
                self.guard()
                panel = self.open_github()
                self.wait(lambda: self.found('publish_tab', panel), 'Publish tab after refresh').click()
                self.wait(lambda: self.found('published', panel), 'saved publication status after refresh')
                refreshed_publication = True
                return False
            saw_publishing = saw_publishing or busy
            if time.monotonic() >= progress_at:
                print(f'Publication state: publishing={busy}, ready={ready}, unpublished={unpublished}', flush=True)
                progress_at = time.monotonic() + 10
            if saw_publishing and ready and unpublished and not newer_publication:
                returned_ready_at = returned_ready_at or time.monotonic()
                if time.monotonic() - returned_ready_at > 10:
                    raise DeployError('AI Studio returned to Ready but still reports unpublished changes. No successful deployment was confirmed.')
            else:
                returned_ready_at = None
            confirmed = ((not unpublished or newer_publication) and self.found("ready", panel)
                    and self.found("published", panel) and self.found("republish", panel)
                    and self.found("republish", panel).is_enabled())
            if confirmed:
                self.publication_details = {
                    'published_at_before': before_publication.isoformat() if before_publication else None,
                    'published_at_after': after_publication.isoformat() if after_publication else None,
                    'unpublished_warning': unpublished,
                    'status_refreshed': refreshed_publication,
                }
                if unpublished:
                    self.note('Publication: Ready and a newer Last published timestamp confirm deployment; AI Studio still shows its unpublished warning')
            return confirmed
        # Old Ready is insufficient: require the warning to clear or a newer publication timestamp.
        self.wait(complete, "a fresh publication acknowledgement", self.config.get("publish_timeout_seconds", 900))
        self.note("Publication: republish acknowledged")
        return "republished"

    def run(self, check_only=False):
        self.auth_check()
        self.guard()
        self.wait(lambda: self.config["expected_project_title"] in self.page.title(), "expected project title")
        panel = self.open_github()
        state = self.wait(lambda: self.sync_state(panel), "an explicit sync status")
        if check_only:
            self.note("Check only: account/repository verified; no Pull or Republish was clicked")
            return {"status": "checked", "sync": state}
        if not self.config.get("selectors_verified"):
            raise DeployError("Verify selectors against this project first, then set selectors_verified=true locally.")
        self.synchronize(panel)
        status = self.publish(panel)
        return {"status": status, **self.publication_details}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", default=r"C:\aistudio-cd\config.json")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--login", action="store_true")
    mode.add_argument("--check", action="store_true")
    mode.add_argument("--deploy", action="store_true")
    parser.add_argument("--expected-sha", default="")
    args = parser.parse_args(argv)
    config = load_config(args.config)
    report = {"time": datetime.now(timezone.utc).isoformat(), "expected_sha": args.expected_sha,
              "revision_verification": "workflow verifies latest main; AI Studio UI does not expose an exact deployed SHA"}
    with profile_lock(config["state_dir"]):
        if args.login:
            report.update(manual_login(config))
            Path(config["state_dir"], "last-result.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
            print('Login window closed. Run --check to verify the saved session.', flush=True)
            return 0
        from playwright.sync_api import sync_playwright, Error as PlaywrightError
        with sync_playwright() as playwright:
            try:
                context = playwright.chromium.launch_persistent_context(
                    config["profile_dir"], channel=config.get("browser_channel", "chrome"),
                    headless=False, chromium_sandbox=True, viewport={"width": 1440, "height": 1000})
            except PlaywrightError:
                raise DeployError('Cannot open the dedicated browser profile. Close its other Chrome windows and retry; the normal Chrome profile is not used.') from None
            try:
                page = context.pages[0] if context.pages else context.new_page()
                def log_rpc_status(response):
                    target = urlparse(response.url)
                    if (target.hostname and target.hostname.endswith('.google.com')
                            and '/$rpc/' in target.path and response.request.method == 'POST'):
                        # Status and method only: never log request bodies, keys or cookies.
                        print('Google RPC:', target.path.rsplit('/', 1)[-1], response.status, flush=True)
                page.on('response', log_rpc_status)
                print('Browser: opening configured AI Studio project', flush=True)
                page.goto(config["project_url"], wait_until="domcontentloaded", timeout=60000)
                # Deploy uses the settings panel; the editor tree may stay hidden in preview mode.
                # Controller validates the project, GitHub account, repository and fresh sync state.
                print('Browser: checking deployment controls', flush=True)
                controller = Controller(page, config, lambda: revision_guard(config['expected_repository'], args.expected_sha))
                report.update(controller.run(check_only=args.check or args.login))
                report["stages"] = controller.events
            except Exception as exc:
                report.update(status="failed", error=type(exc).__name__)
                # No screenshot, HTML dump, cookies or profile are uploaded to CI artifacts.
                raise
            finally:
                Path(config["state_dir"], "last-result.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
                try:
                    context.close()
                except PlaywrightError:
                    # Do not mask the actual deployment failure when cancellation closes Chrome.
                    print('Browser cleanup: context was already closed', flush=True)
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except DeployError as error:
        print("STOP: " + str(error), file=sys.stderr)
        raise SystemExit(1)
