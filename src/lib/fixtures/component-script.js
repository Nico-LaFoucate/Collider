// Test support: run the REAL <script> of a .svelte file without a browser.
//
// What the cards and the page do between a click and the backend's answer lives in their scripts.
// This takes that script as it is written, compiles it as a Svelte module (so $state, $derived and
// $effect work), and gives it a scripted backend. The markup is not rendered.
//
//   const { fake, mount } = await loadComponent("AppCard.svelte", { cache: "card" });
//   fake.on.launchApp = () => ({ step: "Running" });
//   const card = await mount({ app, prefix }, ["onLaunch", "step"]);
//   await card.c.onLaunch();   card.c.step   card.unmount();
import { compileModule } from "svelte/compiler";
import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const lib = join(dirname(fileURLToPath(import.meta.url)), "..");

/** `cache`: a folder name of the test file's own (test files run at the same time). */
export async function loadComponent(file, { cache }) {
  const out = join(lib, "../../node_modules/.cache/collider-component-test", cache);
  mkdirSync(out, { recursive: true });
  const url = (name) => pathToFileURL(join(out, name)).href;
  const compile = (src, filename) =>
    compileModule(src, { filename, generate: "client" }).js.code.replaceAll('"$lib/i18n"', '"./i18n/index.js"').replace(/"\$lib\/([^"]+)"/g, (_, p) => `"./${p}"`);

  // The backend: every function api.js exports, answered by fake.on.<name> and recorded.
  const names = [...readFileSync(join(lib, "api.js"), "utf8").matchAll(/export async function (\w+)/g)].map((m) => m[1]);
  writeFileSync(join(out, "api.js"), `
    export const fake = { calls: [], on: {} };
    async function call(name, args) { fake.calls.push([name, ...args]); return fake.on[name]?.(...args); }
    ${names.map((n) => `export const ${n} = (...a) => call("${n}", a);`).join("\n")}`);
  // Svelte's lifecycle and the parts of Tauri the scripts touch.
  writeFileSync(join(out, "host.js"), `
    export { untrack } from "svelte/internal/client";
    export const life = { mount: [], destroy: [], close: null };
    export const onMount = (f) => life.mount.push(f);
    export const onDestroy = (f) => life.destroy.push(f);
    export const getCurrentWindow = () => ({
      isMaximized: async () => false, onResized: async () => () => {}, destroy: async () => {},
      onCloseRequested: async (f) => { life.close = f; return () => {}; } });
    export const getCurrentWebview = () => ({ onDragDropEvent: async () => () => {} });
    export const open = async () => null;`);
  cpSync(join(lib, "i18n"), join(out, "i18n"), { recursive: true });
  for (const plain of readdirSync(lib).filter((f) => /^[\w-]+\.js$/.test(f) && f !== "api.js")) cpSync(join(lib, plain), join(out, plain));

  const scriptOf = (name) => readFileSync(join(lib, name), "utf8").split("<script>")[1].split("</script>")[0];
  const local = new Set();
  let script = scriptOf(file);
  const head = [];
  script = script.replace(/^\s*import\s+([\s\S]*?)\s+from\s+"([^"]+)";.*$/gm, (_, what, from) => {
    if (from.endsWith(".svelte")) head.push(`const ${what} = null;`);
    else if (from === "svelte") head.push(`import ${what} from "./host.js";`);
    else if (from.startsWith("@tauri-apps/")) head.push(`import ${what} from "./host.js";`);
    else if (from === "$lib/i18n") head.push(`import ${what} from "./i18n/index.js";`);
    else {
      if (from.endsWith(".svelte.js")) local.add(from.replace("$lib/", ""));
      head.push(`import ${what} from "${from}";`);
    }
    return "";
  });
  for (const store of local) writeFileSync(join(out, store), compile(readFileSync(join(lib, store), "utf8"), store));
  // Store subscriptions exist only in components; the tests run in English.
  script = script.replace(/\$tr\b/g, "t").replace(/\$locale\b/g, '"en"');
  script = script.replace(/let \{([^}]*)\} = \$props\(\);/, (_, list) => list.split(",").map((x) => x.trim()).filter(Boolean)
    .map((x) => { const [n, d] = x.split(/\s*=\s*/); return `let ${n} = $derived(__props.${n} ?? ${d ?? "undefined"});`; }).join("\n"));

  const writable = (name) => new RegExp(`let ${name} = \\$state\\(`).test(script);   // the script's own state
  let n = 0;
  const { fake } = await import(url("api.js"));
  const { life } = await import(url("host.js"));
  const modules = new Map();
  async function build(expose) {
    const key = expose.join(",");
    if (!modules.has(key)) {
      const name = `component-${n++}.js`;
      writeFileSync(join(out, name), compile(`${head.join("\n")}
        export function mount(given) {
          const __props = $state(given);
          let c;
          const stop = $effect.root(() => {
            ${script}
            c = { ${expose.map((e) => `get ${e}() { return ${e}; }${writable(e) ? `, set ${e}(v) { ${e} = v; }` : ""}`).join(", ")} };
          });
          return { c, props: __props, stop };
        }`, name));
      modules.set(key, await import(url(name)));
    }
    return modules.get(key);
  }
  return {
    fake,
    /** One of the script's own stores, the same instance it uses. */
    store: (name) => import(url(name)),
    /** Mount it; `expose` names the script's variables and functions to reach through `.c`. */
    async mount(props, expose) {
      const m = await build(expose);
      life.mount = []; life.destroy = [];
      const inst = m.mount(props);
      const { mount: mounted, destroy } = life;
      const undo = mounted.map((f) => f());
      return { c: inst.c, props: inst.props, close: () => { let held = false; life.close({ preventDefault: () => (held = true) }); return held; },
               unmount() { for (const u of undo) if (typeof u === "function") u(); destroy.forEach((f) => f()); inst.stop(); } };
    },
  };
}

/** Let promises and effects run. */
export const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

/** A promise resolved by hand: `const d = deferred(); ... d.resolve(x)`. */
export function deferred() {
  let resolve, reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}
