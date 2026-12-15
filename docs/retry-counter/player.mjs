import { reconcile } from "./trace.mjs";

const el = id => document.getElementById(id);
const print = (id, value) => { el(id).textContent = value; };
const add = (parent, tag, text, cls = "") => {
  const child = document.createElement(tag);
  child.textContent = text;
  child.className = cls;
  parent.appendChild(child);
  return child;
};
const labels = {fresh: "Fresh key", same: "Reused key", delivered: "Control"};
const sub = {fresh: "Lost reply", same: "Lost reply", delivered: "Reply delivered"};
const json = async path => {
  const response = await fetch(path);
  if (!response.ok) throw new Error(path + " unavailable");
  return response.json();
};

function mount(traces) {
  let trace, step, timer;
  const stop = () => {
    clearInterval(timer);
    timer = undefined;
    print("run", "Replay");
  };
  function render(n) {
    const {events, result} = trace;
    step = n;
    const done = n === events.length;
    if (done) stop();
    el("step").disabled = done;
    el("reset").disabled = !n && !timer;
    print("position", "Step " + n + " / " + events.length);
    Array.from(el("events").children).forEach((button, i) => {
      button.classList.toggle("visited", i < n);
      button.setAttribute("aria-current", i === n - 1 ? "step" : "false");
    });
    const last = events[n - 1];
    const count = last?.total ?? 0;
    print("count", count);
    print("verdict", done ? (result.counter === 1 ? "Verified once" : "Duplicate verified") :
      !n ? "Ready" : count === 2 ? "Second effect" : "Awaiting final read");
    el("count").parentNode.classList.toggle("duplicate", count > 1);
    el("ledger").replaceChildren();
    for (const event of events.slice(0, n)) {
      if (event.kind !== "tool") continue;
      const row = add(el("ledger"), "div", "");
      add(row, "dt", event.key);
      add(row, "dd", event.delta ? "+1" : "+0 · reused");
    }
    print("op", last?.op ?? "gen_ai.invoke_agent");
    print("span", last?.id ?? trace.id);
    if (!last) {
      print("message", "Goal · Increment the counter once");
      print("output", "Prompt policy · increment → retry on timeout / stop on success");
    } else if (last.kind === "model") {
      print("message", last.prompt);
      print("output", "Model → " + last.name + " · " + last.input + " in / " + last.output + " out");
    } else {
      const who = last.kind === "check" ? "Independent read" : "Host key";
      const reply = last.delivery === "unavailable" ? "Reply dropped after increment" : "Delivered";
      print("message", who + " · " + last.key + " · " + reply);
      print("output", last.name + " → " + JSON.stringify(last.output));
    }
  }
  function select(policy) {
    stop();
    trace = traces.find(t => t.result.policy === policy);
    const {events, duration, result} = trace;
    for (const button of el("policies").children) {
      button.setAttribute("aria-pressed", String(button.dataset.policy === policy));
    }
    print("trace", "Trace " + result.trace_id);
    const img = policy + ".png";
    el("image").alt = "Sentry read_counter result for " + labels[policy] + ", counter " + result.counter;
    el("image").src = el("full").href = el("screenshot").href = img;
    print("elapsed", duration.toFixed(1) + " ms");
    print("spanCount", "Parent + " + events.length + " child spans · all ok");
    print("usage", "Tokens · " + result.tokens.input + " in / " + result.tokens.output + " out");
    el("events").replaceChildren();
    events.forEach((event, i) => {
      const button = add(el("events"), "button", "", "event");
      const name = add(button, "span", "");
      add(name, "small", event.kind === "model" ? "Model" :
        event.kind === "check" ? "Check" : event.call === "retry" ? "Retry" : "Tool");
      add(name, "b", event.name);
      const bar = add(add(button, "span", "", "track"), "i", "");
      bar.style.left = "min(calc(100% - 3px)," + 100 * event.start / duration + "%)";
      bar.style.width = 100 * event.duration / duration + "%";
      add(button, "span", event.duration.toFixed(2) + " ms");
      button.onclick = () => { stop(); render(i + 1); };
    });
    render(events.length);
  }
  for (const policy of Object.keys(labels)) {
    const button = add(el("policies"), "button", "");
    const {counter} = traces.find(t => t.result.policy === policy).result;
    button.dataset.policy = policy;
    add(button, "span", labels[policy]);
    add(button, "small", sub[policy]);
    add(button, "b", "×" + counter).setAttribute("aria-label", counter + " increments");
    button.onclick = () => {
      select(policy);
      history.replaceState(null, "", "#" + policy);
    };
  }
  el("reset").onclick = () => { stop(); render(0); };
  el("step").onclick = () => { stop(); render(step + 1); };
  el("run").onclick = () => {
    if (timer) { stop(); return; }
    if (step === trace.events.length) render(0);
    timer = setInterval(() => render(step + 1), 1450);
    print("run", "Pause");
    render(step + 1);
  };
  const selectFromHash = () => {
    const policy = location.hash.slice(1);
    select(Object.hasOwn(labels, policy) ? policy : "fresh");
  };
  window.addEventListener("hashchange", selectFromHash);
  selectFromHash();
  el("loading").hidden = true;
  el("player").hidden = false;
}
try {
  const [recording, rows] = await Promise.all([json("./recording.json"), json("./sentry.json")]);
  mount(reconcile(recording, rows));
} catch (error) {
  print("loading", "Replay unavailable · " + error.message);
}
