import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Effect } from "effect";
import { RemoteComputerUse } from "../../src/main/client-computer-use";
import { readWindows } from "../../src/main/computer-use-target-window";
import { CuaDriverDaemonClient } from "../../src/main/cua-driver-daemon-client";
import { CuaDriverRuntime, resolveCuaDriverEndpoint } from "../../src/main/cua-driver-runtime";
import { ScreenAssistantDesktop } from "../../src/main/screen-assistant-desktop";
import type { AssistantAction } from "../../src/main/screen-assistant-plan";
import { message, PINNED_DRIVER, pause, testDriverOptions } from "../glide-driver-e2e-support";

const out = resolve(".openbot-build/tmp-glide");
mkdirSync(out, { recursive: true });
const run = Effect.runPromise;
const directory = mkdtempSync(join(tmpdir(), "ob-win-"));
const checks: { name: string; passed: boolean; ms?: number; evidence: unknown }[] = [];
const check = (name: string, passed: boolean, evidence: unknown, ms?: number) => {
  checks.push({ name, passed, evidence, ...(ms === undefined ? {} : { ms }) });
  process.stdout.write(
    `${[`${passed ? "ok" : "FAIL"} ${name} ${ms ?? ""} ${passed ? "" : JSON.stringify(evidence)}`].join(" ")}\n`,
  );
};
const powershell = (script: string) =>
  execFileSync("powershell.exe", ["-NoProfile", "-STA", "-Command", script], { encoding: "utf8" }).trim();
const shot = (name: string) =>
  powershell(
    `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object System.Drawing.Bitmap $b.Width,$b.Height; $g=[System.Drawing.Graphics]::FromImage($i); $g.CopyFromScreen(0,0,0,0,$i.Size); $i.Save('${join(out, `${name}.png`)}')`,
  );
const cursor = () =>
  powershell(
    'Add-Type -AssemblyName System.Windows.Forms; $p=[System.Windows.Forms.Cursor]::Position; "$($p.X) $($p.Y)"',
  );
const [screenWidth, screenHeight] = powershell(
  'Add-Type -AssemblyName System.Windows.Forms; $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; "$($b.Width) $($b.Height)"',
)
  .split(" ")
  .map(Number);
const display = { x: 0, y: 0, width: screenWidth ?? 1024, height: screenHeight ?? 768 };
process.stdout.write(`${["display", display].join(" ")}\n`);
const runtime = new CuaDriverRuntime({
  executable: PINNED_DRIVER,
  endpoint: await run(
    resolveCuaDriverEndpoint({ platform: process.platform, userDataPath: directory, temporaryDirectory: directory }),
  ),
  stateDirectory: join(directory, "home"),
  platform: process.platform,
  supported: true,
  drawsCursor: false,
  hostBundleId: "run.openbot.tmp-glide",
});
const driver = new RemoteComputerUse(testDriverOptions(runtime));
const reads = new CuaDriverDaemonClient(() => runtime.socketPath());
const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const edgeProfile = join(directory, "edge");
const opened: ReturnType<typeof spawn>[] = [];
const desktop = new ScreenAssistantDesktop({
  driver,
  windows: () => reads.listWindows(),
  permitted: () => true,
  display,
  target: { agentId: "screen-test", serverId: "local" },
  agentName: "Test",
  coveringWindows: () => new Set(),
  toDesktop: (rect) => rect,
  fromDesktop: (rect) => rect,
  linkBrowser: () => "msedge",
  openPage: (url) =>
    Effect.sync(() => {
      opened.push(spawn(edge, [`--user-data-dir=${edgeProfile}`, "--no-first-run", "--no-default-browser-check", url]));
    }),
});
const at = (x: number, y: number) => ({ x: (x * 1000) / display.width, y: (y * 1000) / display.height });
const act = async (action: AssistantAction) => {
  const front = await run(desktop.front());
  const start = performance.now();
  await run(desktop.perform(action, front));
  return Math.round(performance.now() - start);
};
const step = async (name: string, action: AssistantAction, passes: () => unknown) => {
  try {
    const ms = await act(action);
    let evidence = passes();
    for (let tries = 0; !evidence && tries < 30; tries++) {
      await pause(100);
      evidence = passes();
    }
    check(name, Boolean(evidence), evidence || "no effect", ms);
  } catch (error) {
    check(name, false, message(error));
  }
};
const section = async (name: string, work: () => Promise<void>) => {
  try {
    await work();
  } catch (error) {
    check(name, false, message(error));
  }
  try {
    shot(name);
    writeFileSync(
      join(out, `${name}-windows.json`),
      JSON.stringify(readWindows(await run(reads.listWindows())), null, 2),
    );
  } catch (error) {
    process.stdout.write(`${["evidence failed", message(error)].join(" ")}\n`);
  }
};
try {
  const started = performance.now();
  await run(runtime.start());
  check("driver starts", true, runtime.socketPath(), Math.round(performance.now() - started));
  const log = join(out, "receiver.log");
  writeFileSync(log, "");
  const exe = join(directory, "GlideReceiver.exe");
  await section("receiver", async () => {
    powershell(
      `Add-Type -TypeDefinition (Get-Content -Raw '${resolve("scripts/tmp-glide/receiver.cs")}') -ReferencedAssemblies System.Windows.Forms,System.Drawing -OutputType WindowsApplication -OutputAssembly '${exe}'`,
    );
    const child = spawn(exe, [log]);
    opened.push(child);
    const lines = () => readFileSync(log, "utf8").split(/\r?\n/u);
    const seen = (match: (line: string) => boolean) => lines().find(match);
    for (let tries = 0; !seen((line) => line.startsWith("ready ")) && tries < 100; tries++) await pause(100);
    const [, ox, oy] = (seen((line) => line.startsWith("ready ")) ?? "").split(" ").map(Number);
    if (ox === undefined || oy === undefined) throw new Error("no receiver");
    const window = readWindows(await run(reads.listWindows())).find((row) => row.pid === child.pid);
    check("receiver bounds", !!window && window.onScreen && window.onCurrentSpace, window);
    await step("focus app", { kind: "focus", app: "GlideReceiver" }, () => "done");
    const front = await run(desktop.front());
    check("receiver is in front", front?.pid === child.pid, front);
    const before = cursor();
    await step("click button", { kind: "click", ...at(ox + 110, oy + 50) }, () => seen((line) => line === "click"));
    check("click keeps the user pointer", cursor() === before, { before, after: cursor() });
    await step("click field", { kind: "click", ...at(ox + 150, oy + 112) }, () =>
      seen((line) => line === "focus field"),
    );
    await step("type", { kind: "type", text: "Sky Zażółć 你好 🙂" }, () =>
      seen((line) => line === "text Sky Zażółć 你好 🙂"),
    );
    await step("select all", { kind: "key", name: "a", modifiers: ["ctrl"] }, () =>
      seen((line) => line.startsWith("key A, Control")),
    );
    await step("replace", { kind: "type", text: "new" }, () => lines().filter(Boolean).at(-1) === "text new" && "new");
    await step("backspace", { kind: "key", name: "backspace" }, () => seen((line) => line === "text ne"));
    await step("double click", { kind: "click", ...at(ox + 420, oy + 80), count: 2 }, () =>
      seen((line) => line.startsWith("double ")),
    );
    await step("right click", { kind: "click", ...at(ox + 420, oy + 80), button: "right" }, () =>
      seen((line) => line.startsWith("down Right 60 50")),
    );
    await step("ctrl click", { kind: "click", ...at(ox + 480, oy + 120), modifier: "ctrl" }, () =>
      seen((line) => line.startsWith("down Left 120 90 Control")),
    );
    await step("scroll", { kind: "scroll", ...at(ox + 150, oy + 380), direction: "down", amount: 3 }, () =>
      seen((line) => line.startsWith("scroll ")),
    );
    const mark = lines().length;
    const end = at(ox + 620, oy + 200);
    await step("drag", { kind: "drag", ...at(ox + 400, oy + 60), x2: end.x, y2: end.y }, () =>
      lines()
        .slice(mark - 1)
        .find((line) => line.startsWith("up Left")),
    );
    const moves = lines().slice(mark - 1);
    check(
      "drag path",
      moves.some((line) => line.startsWith("down Left 40 30")) &&
        moves.filter((line) => line.startsWith("move ")).length > 3 &&
        moves.some((line) => line === "up Left 260 170"),
      moves,
    );
    await step("frame", { kind: "frame", x: 100, y: 100, x2: 900, y2: 900 }, () =>
      seen((line) => line.startsWith("size ")),
    );
  });
  await section("notepad", async () => {
    await step("launch notepad", { kind: "launch", app: "notepad" }, () => "done");
    await pause(1500);
    const front = await run(desktop.front());
    check("notepad is in front", /notepad/iu.test(front?.appName ?? ""), front);
    await step("notepad type", { kind: "type", text: "Hello from Glide" }, () => "sent");
    await step("notepad select", { kind: "key", name: "a", modifiers: ["ctrl"] }, () => "sent");
    await step("notepad copy", { kind: "key", name: "c", modifiers: ["ctrl"] }, () => "sent");
    await pause(500);
    const clipboard = powershell("Get-Clipboard");
    check("notepad text", clipboard === "Hello from Glide", clipboard);
  });
  const posts: string[] = [];
  const server = createServer((request, response) => {
    if (request.url?.startsWith("/event")) {
      posts.push(decodeURIComponent(request.url.slice(7)));
      return response.end();
    }
    response.setHeader("content-type", "text/html; charset=utf-8");
    return response.end(`<!doctype html><title>Glide page</title><style>body{margin:0;height:4000px;font:20px sans-serif}
#c{position:absolute;left:40px;top:40px;width:200px;height:60px}#i{position:absolute;left:40px;top:140px;width:300px;height:40px}
#d{position:absolute;left:400px;top:40px;width:300px;height:200px;background:#bcd}</style><button id=c>Add</button><input id=i><div id=d></div>
<script>const s=(t)=>fetch("/event?"+encodeURIComponent(t));c.onclick=()=>s("click");i.oninput=()=>s("text "+i.value);
let n=0;addEventListener("scroll",()=>{if(!n++)s("scroll")});let m=0;d.onpointerdown=(e)=>{m=0;s("down "+e.offsetX+" "+e.offsetY)};d.onpointermove=()=>m++;d.onpointerup=(e)=>s("up "+e.offsetX+" "+e.offsetY+" moves "+m);
s("ready "+(screenX+(outerWidth-innerWidth)/2)+" "+(screenY+outerHeight-innerHeight)+" "+devicePixelRatio+" "+innerWidth+" "+innerHeight)</script>`);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const posted = (text: string) => () => posts.find((line) => line.startsWith(text));
  await section("edge", async () => {
    await step("open page", { kind: "open", url: `http://127.0.0.1:${port}/` }, posted("ready"));
    await pause(3000);
    const front = await run(desktop.front());
    check("edge is in front", /edge/iu.test(front?.appName ?? ""), front);
    const [, ox, oy] = (posted("ready")() ?? "").split(" ").map(Number);
    if (ox === undefined || oy === undefined) throw new Error("the page did not load");
    await step("edge click", { kind: "click", ...at(ox + 140, oy + 70) }, posted("click"));
    await step("edge field", { kind: "click", ...at(ox + 140, oy + 160) }, () => "sent");
    await step("edge type", { kind: "type", text: "Sky Zażółć" }, posted("text Sky Zażółć"));
    const end = at(ox + 600, oy + 180);
    await step("edge drag", { kind: "drag", ...at(ox + 450, oy + 90), x2: end.x, y2: end.y }, posted("up "));
    await step(
      "edge scroll",
      { kind: "scroll", ...at(ox + 300, oy + 400), direction: "down", amount: 3 },
      posted("scroll"),
    );
    await step("edge new tab", { kind: "key", name: "t", modifiers: ["ctrl"] }, () => "sent");
    await pause(800);
    await step("edge address", { kind: "type", text: `127.0.0.1:${port}/second` }, () => "sent");
    const count = posts.length;
    await step("edge enter", { kind: "key", name: "enter" }, () =>
      posts.slice(count).find((line) => line.startsWith("ready")),
    );
  });
  check("page events", true, posts);
  server.close();
  await run(desktop.stop());
  check("stop ends the sessions", runtime.computerUseSessions().length === 0 && !driver.active(), null);
} catch (error) {
  check("run", false, error instanceof Error ? error.stack : String(error));
} finally {
  for (const child of opened) child.kill();
  await run(Effect.ignore(reads.close()));
  await run(Effect.ignore(runtime.stop()));
  writeFileSync(join(out, "report.json"), JSON.stringify(checks, null, 2));
  process.exit(checks.every((row) => row.passed) ? 0 : 1);
}
