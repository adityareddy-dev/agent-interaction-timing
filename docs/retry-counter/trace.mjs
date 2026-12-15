const requireMatch = (ok, message) => {
  if (!ok) throw new Error(message);
};
const value = (s, key) => s.attributes[key]?.value;
const duration = s => (s.end_timestamp - s.start_timestamp) * 1000;

export function reconcile(recording, readback) {
  const spans = recording.batches.flatMap(([, batch]) => batch.items);
  const index = new Map(readback.map(row => [row.id, row]));
  const distinct = key => new Set(spans.map(span => span[key])).size;
  requireMatch(recording.destination === "sentry" && spans.length === recording.acceptedSpans &&
    spans.length === readback.length && spans.length === index.size &&
    spans.length === distinct("span_id"), "Incomplete Sentry recording");
  requireMatch(recording.results.length === 3 && distinct("trace_id") === 3 &&
    new Set(recording.results.map(r => r.trace_id)).size === 3 &&
    recording.results.map(r => r.policy).join("/") === "same/fresh/delivered", "Unexpected controls");
  for (const span of spans) {
    const row = index.get(span.span_id);
    const op = value(span, "sentry.op");
    requireMatch(row?.trace === span.trace_id && row["span.op"] === op &&
      row["span.description"] === span.name && span.status === "ok", "Unexpected span or trace");
    const required = {
      "gen_ai.chat": ["gen_ai.usage.input_tokens", "gen_ai.usage.output_tokens"],
      "gen_ai.execute_tool": ["fixture.key", "fixture.delivery", "gen_ai.tool.call.result"],
      "gen_ai.invoke_agent": ["fixture.policy"]
    }[op];
    requireMatch(required && required.every(k => row[k] !== undefined && row[k] === value(span, k)),
      "Sentry field mismatch");
  }
  return recording.results.map(result => {
    const trace = spans.filter(s => s.trace_id === result.trace_id);
    const root = trace.find(s => !s.parent_span_id);
    requireMatch(root && value(root, "fixture.policy") === result.policy, "Missing agent");
    const children = trace.filter(s => s !== root).sort((a, b) => a.start_timestamp - b.start_timestamp);
    const ledger = new Map();
    const control = result.policy === "delivered";
    const actions = control ? ["increment", "stop"] : ["increment", "retry"];
    const order = control ? ["model", "first", "model", "read"] :
      ["model", "first", "model", "retry", "read"];
    let turn = 0;
    const events = children.map((span, i) => {
      requireMatch(span.parent_span_id === root.span_id &&
        span.start_timestamp >= root.start_timestamp && span.end_timestamp <= root.end_timestamp &&
        duration(span) > 0, "Child outside agent span");
      const fields = key => value(span, key);
      const common = {id: span.span_id, start: (span.start_timestamp - root.start_timestamp) * 1000,
        duration: duration(span), op: fields("sentry.op")};
      if (common.op === "gen_ai.chat") {
        const choice = result.turns[turn];
        const message = JSON.parse(fields("gen_ai.output.messages"))[0].parts[0].content;
        const prompt = JSON.parse(fields("gen_ai.input.messages"))[0].parts[0].content;
        requireMatch(order[i] === "model" && message === fields("fixture.action") &&
          message === actions[turn] && message === choice.choice.text.trim() &&
          choice.prompt.includes(prompt) && choice.input_ids.length === fields("gen_ai.usage.input_tokens") &&
          choice.usage.completion_tokens === fields("gen_ai.usage.output_tokens"), "Inconsistent model action");
        turn++;
        return {...common, kind: "model", name: fields("fixture.action"),
          input: fields("gen_ai.usage.input_tokens"), output: fields("gen_ai.usage.output_tokens"),
          prompt,
          total: ledger.size};
      }
      const key = fields("fixture.key");
      const call = fields("gen_ai.tool.call.id");
      const name = fields("gen_ai.tool.name");
      const delivery = fields("fixture.delivery");
      const output = JSON.parse(index.get(common.id)["gen_ai.tool.call.result"]);
      const read = name === "read_counter";
      const expectedKey = call === "retry" && result.policy === "fresh" ? "operation-2" : "operation-1";
      requireMatch(order[i] === call && read === (call === "read") &&
        JSON.parse(fields("gen_ai.tool.call.arguments")).key === key && expectedKey === key &&
        delivery === (call === "first" && !control ? "unavailable" : "delivered"),
        "Tool arguments or delivery disagree");
      const before = ledger.size;
      if (!read && !ledger.has(key)) ledger.set(key, ledger.size + 1);
      const delta = ledger.size - before;
      requireMatch((read || name === "increment") && ledger.has(key) &&
        fields("fixture.effect_delta") === delta && fields("fixture.counter") === ledger.size &&
        (read || fields("fixture.deduplicated") === (delta === 0)) &&
        (delivery === "delivered" ? output.counter === ledger.size && output.applied === true :
          output.delivery === "unavailable" && delivery === "unavailable" && call === "first"),
        "Key ledger and recorded outcome disagree");
      return {...common, kind: read ? "check" : "tool", name, call, key, delivery,
        delta, total: ledger.size, output};
    });
    const last = events.at(-1);
    const turns = events.filter(e => e.kind === "model");
    const total = field => turns.reduce((n, e) => n + e[field], 0);
    requireMatch(last?.kind === "check" && last.output.counter === result.counter &&
      value(root, "fixture.goal_met") === (ledger.size === 1) &&
      value(root, "fixture.counter") === ledger.size && result.turns.length === turn &&
      result.counter === ledger.size && turns.length === 2 &&
      total("input") === result.tokens.input && total("output") === result.tokens.output &&
      events.length === (result.policy === "delivered" ? 4 : 5), "Incomplete replay");
    return {events, id: root.span_id, duration: duration(root), result};
  });
}
