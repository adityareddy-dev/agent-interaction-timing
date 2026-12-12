const inputSchema = {
  type: 'object',
  properties: { id: { type: 'string' } },
  required: ['id'],
  additionalProperties: false,
};

export const catalog = [
  ['browse', 'product_price', 'Read the product price in cents', { blue: 2400, green: 2800 }],
  ['browse', 'product_stock', 'Read the available product quantity', { blue: 7 }],
  ['browse', 'product_color', 'Read the product color', { blue: 'navy' }],
  ['browse', 'product_reviews', 'Read the product review count', { blue: 12 }],
  ['cart', 'cart_total', 'Read the cart total in cents', { current: 5200 }],
  ['cart', 'cart_quantity', 'Read the cart item count', { current: 2 }],
  ['cart', 'cart_shipping', 'Read the shipping charge in cents', { current: 500 }],
  ['cart', 'cart_currency', 'Read the cart currency', { current: 'USD' }],
  ['account', 'order_status', 'Read the status of an order', { 'order-7': 'shipped' }],
  ['account', 'order_date', 'Read the date of an order', { 'order-7': '2026-11-25' }],
  ['account', 'order_total', 'Read an order total in cents', { 'order-7': 5200 }],
  ['account', 'order_quantity', 'Read the item count on an order', { 'order-7': 2 }],
].map(([group, name, description, values]) => ({ group, definition: { name, description, inputSchema }, values }));

export const steps = [
  { group: 'browse', name: 'product_price', input: { id: 'blue' }, value: 2400 },
  { group: 'cart', name: 'cart_total', input: { id: 'current' }, value: 5200 },
  { group: 'account', name: 'order_status', input: { id: 'order-7' }, value: 'shipped' },
  { group: 'browse', name: 'product_price', input: { id: 'green' }, value: 2800 },
];

export const modes = ['fixed', 'dynamic', 'host-deferred'];

export const html = `
<title>Read-only WebMCP shopping catalog</title>
<h1>Read-only shopping catalog</h1>
<script>
const tools = ${JSON.stringify(catalog)};
const context = document.modelContext;
let registration, activeKey;
let epoch = 0;
let callbacks = [];

window.catalogFixture = {
  async transition(mode, group, control) {
    const start = performance.now();
    const key = mode === 'dynamic' ? group : 'all';
    const added = [], removed = [];
    if (key !== activeKey) {
      if (registration) {
        removed.push(...registration.names);
        registration.controller.abort();
      }
      registration = { controller: new AbortController(), names: [] };
      for (const { group: toolGroup, definition, values } of tools) {
        if (key !== 'all' && key !== toolGroup) continue;
        if (control === 'missing-registration' && definition.name === 'cart_total') continue;
        await context.registerTool({
          ...definition,
          execute({ id }) {
            callbacks.push({ name: definition.name, id });
            if (!Object.hasOwn(values, id)) throw new Error('Unknown fixture ID: ' + id);
            const value = control === 'wrong-output' && definition.name === 'product_price' ? -1 : values[id];
            return { id, value };
          },
        }, { signal: registration.controller.signal });
        registration.names.push(definition.name);
        added.push(definition.name);
      }
      activeKey = key;
    }
    return { added, removed, pageMs: performance.now() - start };
  },
  reset() {
    registration?.controller.abort();
    registration = undefined;
    activeKey = undefined;
    callbacks = [];
    epoch++;
    return this.snapshot();
  },
  snapshot() {
    return { epoch, timeOrigin: performance.timeOrigin, registered: registration?.names ?? [], callbacks };
  },
};
</script>`;
