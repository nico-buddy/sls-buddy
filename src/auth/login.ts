import fs from "node:fs";
import path from "node:path";
import { chromium, type BrowserContext, type Locator, type Page } from "playwright-core";
import { LoginError } from "../errors";
import { chromeProfilePath, ensureSlsbUserDir, slsbUserDir, type PathOptions } from "./paths";
import { saveSession, type Cookie } from "./session";
import { totp } from "./totp";
import type { LoginConfig } from "./login-config";

const RAM_LOGIN = "https://signin.aliyun.com/login.htm";
const CONSOLE_HOME = "https://sls.console.aliyun.com/";
const POLL_MS = 150;
const PROBE_MS = 500;
const NAV_TIMEOUT_MS = 30000;

const LOGIN_ERROR_PATTERN =
  /(账号或密码错误|用户名或密码错误|密码错误|用户名错误|账号不存在|用户不存在|账户不存在|账号已被锁定|账户已被锁定|已被锁定|验证码错误|验证码已过期|登录失败|非法请求|账号存在风险|密码已过期|密码过期|密码已失效|password has expired|password expired|Invalid username or password|Incorrect username or password|Your account has been locked)/i;

const CAPTCHA_TEXT_PATTERN =
  /(拖动.{0,6}(滑块|下方)|请按住.{0,6}(滑块|拖动)|向右滑动|点击完成验证|滑块验证|安全验证)/;

const CAPTCHA_SELECTORS = [
  "[id^='nc_']",
  "[class*='nc-container']",
  "[class*='nc_wrapper']",
  "[class*='slider']",
  "iframe[src*='captcha']",
  "iframe[src*='baxia']",
  "#baxia-dialog-content",
];

export interface LoginResult {
  ok: true;
  accountType: "ram";
  username: string;
  cookieCount: number;
  sessionFile: string;
  url: string;
}

function ramLoginUrl(username: string): string {
  const params = new URLSearchParams({
    username,
    callback: CONSOLE_HOME,
  });
  return `${RAM_LOGIN}?${params.toString()}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function visible(locator: Locator): Promise<boolean> {
  try {
    return await locator.first().isVisible();
  } catch {
    return false;
  }
}

async function clickByText(page: Page, texts: string[]): Promise<boolean> {
  for (const text of texts) {
    const btn = page.getByRole("button", { name: text, exact: true });
    if (await visible(btn)) {
      try {
        await btn.first().click({ timeout: 3000 });
        return true;
      } catch {
        // fall through to the next strategy
      }
    }
  }
  for (const text of texts) {
    const generic = page.getByText(text, { exact: true });
    if (await visible(generic)) {
      try {
        await generic.first().click({ timeout: 3000 });
        return true;
      } catch {
        // try next
      }
    }
  }
  return false;
}

async function fillIfVisible(page: Page, selector: string, value: string): Promise<boolean> {
  const loc = page.locator(selector);
  if (!(await visible(loc))) return false;
  try {
    await loc.first().click({ timeout: 3000 });
    await loc.first().fill(value);
    return true;
  } catch {
    return false;
  }
}

async function mfaInput(page: Page): Promise<Locator | null> {
  const selectors = [
    "input[placeholder*='安全码']",
    "input[placeholder*='验证码']",
    "input[placeholder*='6 位']",
    "input[placeholder*='6-digit' i]",
    "input[placeholder*='security code' i]",
    "input[name*='mfa' i]",
    "input[id*='mfa' i]",
  ];
  for (const selector of selectors) {
    const loc = page.locator(selector);
    if (await visible(loc)) return loc.first();
  }
  return null;
}

async function captchaVisible(page: Page, bodyText: string): Promise<boolean> {
  if (CAPTCHA_TEXT_PATTERN.test(bodyText)) return true;
  const frames = page.frames();
  for (const frame of frames) {
    for (const selector of CAPTCHA_SELECTORS) {
      const found = await frame
        .locator(selector)
        .first()
        .isVisible()
        .catch(() => false);
      if (found) return true;
    }
  }
  return false;
}

function onConsole(page: Page): boolean {
  const url = page.url();
  return /console\.aliyun\.com/i.test(url) && !/login|signin/i.test(url);
}

function hasTicket(cookies: Cookie[]): boolean {
  return cookies.some((c) => c.name === "login_aliyunid_ticket" && c.value);
}

function matchingLine(text: string, pattern: RegExp): string | null {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+/g, " ").trim();
    if (line && pattern.test(line)) return line.slice(0, 140);
  }
  return null;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

interface DiagPaths {
  log: string;
  shot: string;
  dump: string;
}

function diagPaths(options: PathOptions): DiagPaths {
  const dir = slsbUserDir(options);
  return {
    log: path.join(dir, "login.log"),
    shot: path.join(dir, "login-failure.png"),
    dump: path.join(dir, "login-failure.txt"),
  };
}

async function closeQuietly(context: BrowserContext | null): Promise<void> {
  if (!context) return;
  await Promise.race([
    context.close().catch(() => undefined),
    sleep(5000).then(() => undefined),
  ]);
}

export async function login(
  config: LoginConfig,
  options: PathOptions = {}
): Promise<LoginResult> {
  if (config.accountType && config.accountType !== "ram") {
    throw new LoginError("当前只支持 RAM 用户登录");
  }
  ensureSlsbUserDir(options);
  const diag = diagPaths(options);
  const started = Date.now();
  // Append each step immediately: the process may be killed by a caller
  // timeout before the login finishes, and the trace is the only clue left.
  try {
    fs.writeFileSync(diag.log, "", "utf8");
  } catch {
    // best effort
  }
  const log = (message: string): void => {
    try {
      fs.appendFileSync(
        diag.log,
        `${((Date.now() - started) / 1000).toFixed(2)}s ${message}\n`,
        "utf8"
      );
    } catch {
      // diagnostics must never break login
    }
  };

  let context: BrowserContext | null = null;
  let page: Page | null = null;
  let failureDetail = "";

  try {
    log(`start user=${config.username} headed=${config.headed} timeout=${config.loginTimeoutSec}s`);
    try {
      context = await chromium.launchPersistentContext(chromeProfilePath(options), {
        executablePath: config.chromePath,
        headless: !config.headed,
        viewport: { width: 1280, height: 860 },
        locale: "zh-CN",
        args: [
          "--disable-blink-features=AutomationControlled",
          "--no-first-run",
          "--no-default-browser-check",
        ],
      });
    } catch (err) {
      const message = errorMessage(err);
      log(`launch failed: ${message}`);
      if (/SingletonLock|ProcessSingleton|already in use|Target page, context or browser has been closed|Process failed to launch/i.test(message)) {
        throw new LoginError(
          `启动登录浏览器失败（Chrome 配置目录可能被另一个残留的 slsb Chrome 占用）：${message}`
        );
      }
      throw new LoginError(`启动登录浏览器失败：${message}`);
    }

    page = context.pages()[0] || (await context.newPage());
    const deadline = Date.now() + config.loginTimeoutSec * 1000;

    // Initial navigation: fail fast on a broken network/proxy instead of
    // silently polling for loginTimeoutSec.
    let navError = "";
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        await page.goto(ramLoginUrl(config.username), {
          waitUntil: "domcontentloaded",
          timeout: Math.max(5000, Math.min(NAV_TIMEOUT_MS, deadline - Date.now())),
        });
        navError = "";
        log(`signin page loaded (attempt ${attempt}) ${page.url()}`);
        break;
      } catch (err) {
        navError = errorMessage(err);
        log(`signin page load failed (attempt ${attempt}): ${navError}`);
        if (attempt < 3) await sleep(400);
      }
    }
    if (navError) {
      throw new LoginError(
        `打开 RAM 登录页失败：${navError}。请检查本机网络/代理是否能访问 signin.aliyun.com。`
      );
    }

    let lastUrl = "";
    let lastProbe = 0;
    let filledUser = false;
    let filledPass = false;
    let submittedMfa = false;
    let askedManual = false;
    let reloads = 0;
    let lastReload = 0;

    while (Date.now() < deadline) {
      const url = page.url();
      if (url !== lastUrl) {
        log(`url => ${url}`);
        lastUrl = url;
      }

      const cookies = (await context.cookies()) as Cookie[];
      if (onConsole(page) && hasTicket(cookies)) {
        const file = saveSession(cookies, options);
        log(`success cookies=${cookies.length} url=${url}`);
        return {
          ok: true,
          accountType: "ram",
          username: config.username,
          cookieCount: cookies.length,
          sessionFile: file,
          url,
        };
      }

      // Some flows bounce through account.aliyun.com/login before rendering
      // the RAM form. Re-open the signin entry a couple of times, then let the
      // normal state machine handle whatever page is shown.
      if (
        /account\.aliyun\.com\/login/i.test(url) &&
        !filledUser &&
        !filledPass &&
        reloads < 2 &&
        Date.now() - lastReload > 1500
      ) {
        reloads += 1;
        lastReload = Date.now();
        log(`bounced to account login page, reopening signin (${reloads})`);
        try {
          await page.goto(ramLoginUrl(config.username), {
            waitUntil: "domcontentloaded",
            timeout: Math.max(5000, Math.min(NAV_TIMEOUT_MS, deadline - Date.now())),
          });
        } catch (err) {
          log(`reopen signin failed: ${errorMessage(err)}`);
        }
        continue;
      }

      if (!filledUser) {
        if (await fillIfVisible(page, "#loginName", config.username)) {
          filledUser = true;
          log("filled username");
          const clicked = await clickByText(page, ["下一步", "Next"]);
          if (!clicked) await page.locator("#loginName").press("Enter").catch(() => undefined);
          log(`submitted username (button=${clicked})`);
          await sleep(200);
          continue;
        }
        if (await visible(page.locator("#loginPassword"))) {
          filledUser = true;
          log("password field already visible; skipping username step");
        }
      } else if (!filledPass) {
        if (await fillIfVisible(page, "#loginPassword", config.password)) {
          filledPass = true;
          log("filled password");
          const clicked = await clickByText(page, ["登录", "Log On", "Sign in"]);
          if (!clicked) await page.locator("#loginPassword").press("Enter").catch(() => undefined);
          log(`submitted password (button=${clicked})`);
          await sleep(200);
          continue;
        }
      } else {
        const mfa = await mfaInput(page);
        if (mfa && !submittedMfa) {
          if (config.mfaSecret) {
            await mfa.fill(totp(config.mfaSecret));
            submittedMfa = true;
            log("filled mfa");
            const clicked = await clickByText(page, [
              "提交验证",
              "验证",
              "确定",
              "Submit",
              "Verify",
              "Confirm",
            ]);
            if (!clicked) await mfa.press("Enter").catch(() => undefined);
            log(`submitted mfa (button=${clicked})`);
            await sleep(200);
            continue;
          }
          if (!config.headed) {
            log("mfa required but no mfaSecret and headless");
            throw new LoginError(
              "RAM 登录需要 MFA。请配置 SLSB_MFA_SECRET / SLSW_MFA_SECRET，或把 headed 设为 true 后在窗口里输入验证码。"
            );
          }
          if (!askedManual) {
            askedManual = true;
            log("waiting for manual mfa in headed window");
            console.error(
              "RAM 登录需要 MFA。请在打开的浏览器窗口里输入 6 位验证码并提交，脚本会继续等待。"
            );
          }
        }
      }

      if (Date.now() - lastProbe >= PROBE_MS) {
        lastProbe = Date.now();
        const text = await page
          .locator("body")
          .innerText({ timeout: 1000 })
          .catch(() => "");
        if (filledUser && text) {
          const line = matchingLine(text, LOGIN_ERROR_PATTERN);
          if (line) {
            log(`login error text: ${line}`);
            throw new LoginError(`RAM 登录失败：${line}`);
          }
        }
        if (text || filledPass) {
          const hasMfa = (await mfaInput(page)) !== null;
          if (!hasMfa && (await captchaVisible(page, text))) {
            if (!config.headed) {
              log("captcha detected in headless mode");
              throw new LoginError(
                "RAM 登录出现验证码或安全验证（无头模式无法完成）。请把登录配置里的 headed 设为 true 后重试。"
              );
            }
            if (!askedManual) {
              askedManual = true;
              log("waiting for manual captcha in headed window");
              console.error(
                "RAM 登录页出现验证码或安全验证。请在打开的浏览器窗口里完成，脚本会继续等待。"
              );
            }
          }
        }
      }

      await sleep(POLL_MS);
    }

    failureDetail = `url=${page.url()}`;
    throw new LoginError(
      `RAM 登录超时（${config.loginTimeoutSec}s），停在 ${page.url()}。请确认完整登录名、密码、MFA，以及是否出现验证码。诊断日志：${diag.log}`
    );
  } catch (err) {
    if (page) {
      try {
        failureDetail = `${failureDetail}\nurl=${page.url()}\n${await page
          .locator("body")
          .innerText({ timeout: 1500 })
          .catch(() => "")}`;
      } catch {
        // ignore diagnostics failure
      }
      try {
        await page.screenshot({ path: diag.shot, timeout: 3000 });
        fs.writeFileSync(
          diag.dump,
          `error: ${errorMessage(err)}\n${failureDetail}\n`,
          "utf8"
        );
      } catch {
        // diagnostics are best effort
      }
    }
    if (err instanceof LoginError) throw err;
    throw new LoginError(`RAM 登录失败：${errorMessage(err)}`);
  } finally {
    log(`end ${failureDetail ? "after failure" : "ok"}`);
    await closeQuietly(context);
  }
}
