"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const main = fs.readFileSync(path.join(root, "src", "main.js"), "utf8");
const renderer = fs.readFileSync(path.join(root, "src", "renderer", "app.js"), "utf8");

async function verifyRouting() {
  const handlers = new Map();
  const calls = [];
  const events = [];
  let settings = { dataMode: true };
  let queryResult = { supplementary: "Live telemetry" };
  let queryCount = 0;
  const context = vm.createContext({
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    resolveFrontendWorkflow: (workflow) => workflow || null,
    resolveCredentials: () => ({}),
    loadSettings: () => settings,
    queryEnvironment: async () => { queryCount++; return queryResult; },
    GUIDANCE_INSTRUCTION: "Give documented steps",
    DATA_MODE_INSTRUCTION: "Use telemetry",
    healthChecks: { OPERATIONAL_INSTRUCTION: "Operational" },
    SKILLS_PATH: "/skills",
    callDynatrace: async (_creds, endpoint, options, parse) => {
      calls.push({ endpoint, body: JSON.parse(options.body) });
      return parse({
        headers: { get: () => "application/json" },
        json: async () => ({ text: "The answer", state: "next", metadata: { sources: [{ title: "Install", url: "https://docs.example.com/install" }] } }),
      });
    },
  });
  vm.runInContext(main.slice(main.indexOf("function isGuidanceQuestion("), main.indexOf("function createWindow(")), context);
  context.registerIpc();
  const send = (text, workflow, state, previousAnswerMode) => handlers.get("chat:send")(
    { sender: { isDestroyed: () => false, send: (_name, event) => events.push(event) } },
    { requestId: "test", text, workflow, state, previousAnswerMode }
  );

  for (const text of [
    "how do I deploy the OneAgent",
    "How can I install OneAgent on Windows?",
    "Show me the steps for OneAgent deployment",
    "Configure a Kubernetes integration",
  ]) {
    assert.equal(context.isGuidanceQuestion(text), true, text);
  }
  for (const text of ["How many hosts have OneAgent installed?", "Show deployment status", "How do I check host CPU?", "List current problems"]) {
    assert.equal(context.isGuidanceQuestion(text), false, text);
  }

  const result = await send("how do I deploy the OneAgent", null, "previous");
  assert.equal(queryCount, 0, "How-to guidance must not generate a telemetry query");
  assert.equal(calls[0].endpoint, "/skills/conversations:message");
  assert.equal(calls[0].body.state, "previous");
  assert.equal(calls[0].body.context[0].type, "document-retrieval");
  assert.equal(calls[0].body.context[1].value, "Give documented steps");
  assert.equal(result.answerMode, "guidance");
  assert.equal(result.sources[0].title, "Install");
  assert.ok(events.some((event) => event.type === "answer-mode" && event.mode === "guidance"));

  const followUp = await send("What about Kubernetes?", null, "previous", "guidance");
  assert.equal(followUp.answerMode, "guidance");
  assert.equal(queryCount, 0);
  assert.equal(calls[1].body.state, "previous");

  await send("What about current errors?", null, "previous", "guidance");
  assert.equal(queryCount, 1, "Follow-up telemetry questions must still query the environment");

  await send("How do I check host CPU?");
  assert.equal(queryCount, 2);
  assert.equal(calls[3].body.context[0].value, "Live telemetry");
  assert.equal(calls[3].body.context[1].value, "Use telemetry");

  queryResult = { noDql: true };
  const fallback = await send("What is OneAgent?");
  assert.equal(fallback.answerMode, "guidance");
  assert.equal(calls[4].body.context[0].type, "document-retrieval");

  settings = { dataMode: false };
  const noData = await send("What is OneAgent?");
  assert.equal(noData.answerMode, "guidance");
  assert.equal(queryCount, 3);

  queryResult = { supplementary: "Workflow telemetry" };
  const workflow = await send("ignored", { id: "website-health", question: "How do I configure monitoring?" });
  assert.equal(workflow.answerMode, "data");
  assert.equal(queryCount, 4, "Health workflows must continue querying even with data mode off");
}

function verifyRendering() {
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.innerHTML = ""; }
    appendChild(child) { this.children.push(child); }
    append(...children) { this.children.push(...children); }
  }
  const context = vm.createContext({
    URL,
    document: { createElement: (tag) => new Element(tag) },
    window: {},
    colorizeRenderedTables: () => {},
  });
  vm.runInContext(fs.readFileSync(path.join(root, "node_modules", "markdown-it", "dist", "browser", "markdown-it.umd.min.js"), "utf8"), context);
  context.window.markdownit = context.markdownit;
  vm.runInContext(fs.readFileSync(path.join(root, "src", "renderer", "markdown.js"), "utf8"), context);
  vm.runInContext(renderer.slice(renderer.indexOf("function sanitizeAnswer("), renderer.indexOf("function formatSessionTime(")), context);
  vm.runInContext(renderer.slice(renderer.indexOf("function renderAnswer("), renderer.indexOf("async function sendPrompt(")), context);
  const answer = "### Quick Start\n\nTo view this in Dynatrace:\n1. Open Install > OneAgent.\n2. Select your platform.\n\n### Requirements\n\nUse a supported host.";
  assert.equal(context.sanitizeAnswer(answer, true), answer);
  assert.doesNotMatch(context.sanitizeAnswer(answer), /Select your platform/);
  const div = new Element("div");
  context.renderAnswer(div, {
    text: answer + "\n\n[Guide](https://docs.example.com/install)",
    answerMode: "guidance",
    sources: [
      { title: "Install guide", url: "https://docs.example.com/install" },
      { title: "Unsafe", url: "javascript:alert(1)" },
    ],
  });
  assert.match(div.children[0].innerHTML, /Select your platform/);
  assert.match(div.children[0].innerHTML, /<a href="https:\/\/docs\.example\.com\/install"/);
  const sources = div.children[1].children[1].children;
  assert.equal(sources.length, 1);
  assert.equal(sources[0].children[0].textContent, "Install guide");
  assert.equal(sources[0].children[0].rel, "noopener noreferrer");
  assert.doesNotMatch(context.window.renderMarkdown('<script>alert(1)</script> [bad](javascript:alert(1)) ![image](file:///test)'), /<script>|<a |<img /);
  assert.doesNotMatch(context.window.renderMarkdown("[bad](https://user:password@example.com)"), /<a /);

  let onChatEvent;
  context.api = { onChatEvent: (callback) => { onChatEvent = callback; } };
  context.activeRequest = { id: "stream", div: new Element("div"), text: "", answerMode: "data" };
  context.scrollToBottom = () => {};
  vm.runInContext(renderer.slice(renderer.indexOf("api.onChatEvent("), renderer.indexOf("function renderPromptBar(")), context);
  onChatEvent({ requestId: "stream", type: "answer-mode", mode: "guidance" });
  onChatEvent({ requestId: "stream", type: "tokens", text: answer });
  assert.match(context.activeRequest.div.innerHTML, /Select your platform/);
}

function verifyExternalLinks() {
  let handler;
  const opened = [];
  class BrowserWindow {
    constructor() {
      this.webContents = {
        setWindowOpenHandler: (value) => { handler = value; },
        on: () => {},
      };
    }
    loadFile() {}
    on() {}
  }
  const context = vm.createContext({
    BrowserWindow, URL, path, __dirname: path.join(root, "src"), mainWindow: null,
    shell: { openExternal: (url) => { opened.push(url); return Promise.resolve(); } },
    console,
  });
  vm.runInContext(main.slice(main.indexOf("function createWindow("), main.indexOf("if (!app.requestSingleInstanceLock())")), context);
  context.createWindow();
  for (const url of ["https://docs.example.com/install", "file:///test", "javascript:alert(1)", "https://user:password@example.com"]) {
    assert.equal(handler({ url }).action, "deny");
  }
  assert.deepEqual(opened, ["https://docs.example.com/install"]);
}

function verifyPdfLinks() {
  const context = vm.createContext({ URL, sanitizeHtml: require("sanitize-html") });
  vm.runInContext(main.slice(main.indexOf("function escapePdfHtml("), main.indexOf("function numericMetric(")), context);
  const html = context.buildPdfHtml([{ role: "assistant", html: '<a href="https://docs.example.com/install">Guide</a> <a href="javascript:alert(1)">Unsafe</a> <a href="https://user:password@example.com">Credentials</a>' }]);
  assert.match(html, /<a href="https:\/\/docs\.example\.com\/install">Guide<\/a>/);
  assert.doesNotMatch(html, /href="(?:javascript:|https:\/\/user:)/);
}

verifyRouting().then(() => {
  verifyRendering();
  verifyExternalLinks();
  verifyPdfLinks();
  console.log("PASS: guidance routing, conversation state, telemetry paths, sources, instruction preservation, and safe links");
}).catch((error) => { console.error(error); process.exitCode = 1; });
