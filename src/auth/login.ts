import { chromium, type Locator, type Page } from "playwright-core";
import { chromeProfilePath, ensureSlsbUserDir, type PathOptions } from "./paths";
import { saveSession, type Cookie } from "./session";
import { totp } from "./totp";
import type { LoginConfig } from "./login-config";

const RAM_LOGIN = "https://signin.aliyun.com/login.htm";
const CONSOLE_HOME = "https://sls.console.aliyun.com/";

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
      await btn.first().click();
      return true;
    }
  }
  for (const text of texts) {
    const generic = page.getByText(text, { exact: true });
    if (await visible(generic)) {
      await generic.first().click();
      return true;
    }
  }
  return false;
}

async function fillIfVisible(page: Page, selector: string, value: string): Promise<boolean> {
  const loc = page.locator(selector);
  if (!(await visible(loc))) return false;
  await loc.first().click();
  await loc.first().fill(value);
  return true;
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

function onConsole(page: Page): boolean {
  const url = page.url();
  return /console\.aliyun\.com/i.test(url) && !/login|signin/i.test(url);
}

function hasTicket(cookies: Cookie[]): boolean {
  return cookies.some((c) => c.name === "login_aliyunid_ticket" && c.value);
}

export async function login(
  config: LoginConfig,
  options: PathOptions = {}
): Promise<LoginResult> {
  if (config.accountType && config.accountType !== "ram") {
    throw new Error("当前只支持 RAM 用户登录");
  }
  ensureSlsbUserDir(options);
  const browser = await chromium.launchPersistentContext(chromeProfilePath(options), {
    executablePath: config.chromePath,
    headless: !config.headed,
    viewport: { width: 1280, height: 860 },
    locale: "zh-CN",
    args: ["--disable-blink-features=AutomationControlled"],
  });
  const page = browser.pages()[0] || (await browser.newPage());
  const deadline = Date.now() + config.loginTimeoutSec * 1000;
  let filledUser = false;
  let filledPass = false;
  let filledMfa = false;
  let askedManual = false;

  try {
    await page.goto(ramLoginUrl(config.username), {
      waitUntil: "domcontentloaded",
      timeout: 60000,
    });

    while (Date.now() < deadline) {
      const cookies = (await browser.cookies()) as Cookie[];
      if (onConsole(page) && hasTicket(cookies)) {
        const file = saveSession(cookies, options);
        return {
          ok: true,
          accountType: "ram",
          username: config.username,
          cookieCount: cookies.length,
          sessionFile: file,
          url: page.url(),
        };
      }

      if (/account\.aliyun\.com\/login/i.test(page.url())) {
        await page.goto(ramLoginUrl(config.username), {
          waitUntil: "domcontentloaded",
          timeout: 60000,
        });
      }

      if (!filledUser) {
        const filled = await fillIfVisible(page, "#loginName", config.username);
        if (filled) {
          filledUser = true;
          await clickByText(page, ["下一步", "Next"]);
          await sleep(600);
        }
      }

      if (filledUser && !filledPass) {
        const filled = await fillIfVisible(page, "#loginPassword", config.password);
        if (filled) {
          filledPass = true;
          await clickByText(page, ["登录", "Log On", "Sign in"]);
          await sleep(800);
        }
      }

      const mfa = await mfaInput(page);
      if (mfa && !filledMfa) {
        if (config.mfaSecret) {
          await mfa.fill(totp(config.mfaSecret));
          filledMfa = true;
          await clickByText(page, ["提交验证", "验证", "确定", "Submit", "Verify", "Confirm"]);
        } else if (!config.headed) {
          throw new Error(
            "RAM 登录需要 MFA。请配置 SLSB_MFA_SECRET / SLSW_MFA_SECRET，或把 headed 设为 true 后在窗口里输入验证码。"
          );
        } else if (!askedManual) {
          askedManual = true;
          console.error("RAM 登录需要 MFA。请在打开的浏览器窗口里输入 6 位验证码并提交，脚本会继续等待。");
        }
      }

      if (!mfa) {
        const body = await page.locator("body").innerText().catch(() => "");
        if (/滑块|安全验证|captcha/i.test(body)) {
          if (!config.headed) {
            throw new Error(
              "RAM 登录出现验证码或安全验证。请把登录配置里的 headed 设为 true 后重试。"
            );
          }
          if (!askedManual) {
            askedManual = true;
            console.error("RAM 登录页出现验证码或安全验证。请在打开的浏览器窗口里完成，脚本会继续等待。");
          }
        }
      }

      await sleep(800);
    }
    throw new Error(
      `RAM 登录超时（${config.loginTimeoutSec}s）。请确认完整登录名、密码、MFA，以及是否出现验证码。`
    );
  } finally {
    await browser.close();
  }
}
