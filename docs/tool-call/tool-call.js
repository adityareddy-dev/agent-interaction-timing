// Generated from src/tool-call.mjs by "npm run build:tool-call". Edit that file instead.
(() => {
'use strict';

/**
 * The "tool-call" performance entry from the Agent Interaction Measurement draft, for browsers that
 * have WebMCP but not the entry. https://github.com/WICG/agent-interaction-measurement
 *
 * Run it before the page registers its tools and before other scripts create observers. It can only
 * time tools that are registered after it.
 */

const TYPE = 'tool-call';
const MAX_BUFFER_SIZE = 150;

// Lets a second copy of this file, such as dist/tool-call.js next to the module, find the first one.
const INSTALLATION = Symbol.for('agent-interaction-timing.tool-call');

// The function that adds an entry, for each window where this is installed. Tools keep their wrapped
// callback after an uninstall. It does nothing until the next install.
const reporters = new WeakMap();
const wrapped = new WeakSet();

// What is known about each observer that was made while this was installed. After a new install, an
// observer has to call observe() again.
const observers = new WeakMap();

const isObject = value => (typeof value === 'object' && value !== null) || typeof value === 'function';

/**
 * Returns {native: true} and changes nothing if the browser has the entry. Otherwise returns
 * {native: false, installed, uninstall()}. `installed` is false if the window has no WebMCP at this
 * point. The last uninstall() puts everything back.
 */
function installToolCallTiming(win = globalThis) {
  const existing = win.PerformanceToolCallTiming;
  if (existing) return existing[INSTALLATION] ? share(existing[INSTALLATION]) : { native: true };

  // A page can have a global of its own with one of these names. The browser's has its name as a tag.
  const surfaces = ['ToolManager', 'ModelContext'].filter(name => {
    const prototype = win[name]?.prototype;
    return prototype?.registerTool && prototype[Symbol.toStringTag] === name;
  }).map(name => win[name]);
  if (!surfaces.length || !win.PerformanceObserver) return { native: false, installed: false, uninstall() {} };

  const undo = [];
  const replace = (target, key, changes) => {
    const before = Object.getOwnPropertyDescriptor(target, key);
    const after = { configurable: true, ...before, ...changes };
    Object.defineProperty(target, key, after);
    undo.unshift(() => {
      // Another script may have wrapped this one since. Leave that in place.
      const now = Object.getOwnPropertyDescriptor(target, key);
      if (now?.value !== after.value || now?.get !== after.get) return;
      if (before) Object.defineProperty(target, key, before);
      else delete target[key];
    });
  };

  const installation = { users: 0, remove: () => undo.forEach(step => step()) };
  reporters.set(win, addTimeline(win, replace, installation));
  undo.push(() => reporters.delete(win));
  for (const surface of surfaces) wrapRegisterTool(win, replace, surface);
  return share(installation);
}

function share(installation) {
  let released = false;
  installation.users++;
  return {
    native: false,
    installed: true,
    uninstall() {
      if (released) return;
      released = true;
      if (--installation.users === 0) installation.remove();
    },
  };
}

// ---- Tool calls ----

function wrapRegisterTool(win, replace, surface) {
  const { registerTool } = surface.prototype;
  const { value } = Object.getOwnPropertyDescriptor({
    registerTool(tool) {
      const args = [...arguments];
      // A manager from another window registers the tool in that window's document.
      if (isObject(tool) && this instanceof surface) args[0] = timeTool(win, tool, surface !== win.ToolManager);
      return Reflect.apply(registerTool, this, args);
    },
  }, 'registerTool');
  replace(surface.prototype, 'registerTool', { value });
}

// The browser reads the page's own tool through this proxy, so getters, inherited members, unknown
// members and errors behave as before. The proxy's target is empty because a proxy can't return
// anything but the original callback for a frozen tool.
function timeTool(win, tool, alwaysJSON) {
  const registration = { name: undefined, json: alwaysJSON };
  return new Proxy({}, {
    get(_, key) {
      const value = tool[key];
      if (value === undefined) return value;
      // Convert the name here, so that a toString() still runs once. The browser rejects a symbol.
      if (key === 'name' && typeof value !== 'symbol') return (registration.name = `${value}`);
      if (key === 'naturalLanguageProperties') registration.json = true;
      if (key === 'execute' && typeof value === 'function') return timeExecute(win, value, registration);
      return value;
    },
    has: (_, key) => key in tool,
    ownKeys: () => Reflect.ownKeys(tool),
    getOwnPropertyDescriptor(_, key) {
      const descriptor = Object.getOwnPropertyDescriptor(tool, key);
      return descriptor && { ...descriptor, configurable: true };
    },
  });
}

function timeExecute(win, execute, registration) {
  // One surface can be built on the other. A call still gets one entry.
  if (wrapped.has(execute)) return execute;

  const call = async (_, thisArgument, args) => {
    const run = () => Reflect.apply(execute, thisArgument, args);
    if (!reporters.has(win)) return run();

    const { document, performance } = win;
    const signal = args[1]?.signal;
    let startTime;
    let running = true;
    const finish = () => {
      const endTime = performance.now();
      running = false;
      signal?.removeEventListener('abort', cancel, true);
      return endTime;
    };
    const report = (status, endTime) => {
      // A document that isn't fully active any more has no window.
      if (!document.defaultView) return;
      try {
        reporters.get(win)?.({ name: registration.name, startTime, duration: endTime - startTime, status });
      } catch (error) {
        win.reportError(error); // A problem here must not change what the caller gets.
      }
    };
    // Page script can dispatch its own "abort" event, which doesn't abort anything.
    const cancel = () => { if (signal.aborted) report('cancelled', finish()); };

    // Added first and as a capturing listener, so it runs before all of the page's listeners.
    signal?.addEventListener('abort', cancel, true);
    startTime = performance.now();
    let value;
    try {
      value = await run();
    } catch (error) {
      if (running) {
        const endTime = finish();
        // The browser reads this next. A getter can remove the document, and then there's no entry.
        try { error?.message; } catch {}
        report('error', endTime);
      }
      throw error;
    }
    if (!running) return value;
    const endTime = finish();
    const result = serialize(win, value, registration.json);
    report(result.ok ? 'success' : 'error', endTime);
    return result.value;
  };
  // A long animation frame names the function that the browser called and its file. For a proxy it
  // names nothing, which is better than naming this file.
  const timed = new Proxy(execute, { apply: call });
  wrapped.add(timed);
  return timed;
}

// Runs the page's getters and toJSON() here, and returns a value that the browser serializes to the
// same thing without running them again. For JSON, Chrome 158 to 161 turn an object into JSON and
// anything else into a string. Later versions turn everything into JSON. So an object stays an object
// here, and anything else stays as it is.
function serialize(win, value, json) {
  if (value === undefined) return { ok: true, value };
  try {
    if (!json) return { ok: true, value: win.structuredClone(value) };
    const text = win.JSON.stringify(value);
    if (!isObject(value)) return { ok: text !== undefined, value };
    // JSON has no text for a function, or if toJSON() returns nothing.
    if (text === undefined) return { ok: false, value: { toJSON() {} } };
    const copy = copyJSON(win, text);
    return { ok: true, value: { toJSON: () => copy } };
  } catch (error) {
    if (!isObject(value)) return { ok: false, value };
    // The browser gets the page's own error when it reads this, for JSON and for a structured clone.
    return { ok: false, value: { get toJSON() { throw error; } } };
  }
}

// Returns a value that JSON.stringify() turns into `text`.
function copyJSON(win, text) {
  // Some old libraries add toJSON() to every array or object. It already ran, so hide it.
  const hidden = 'toJSON' in win.Array.prototype;
  const hideToJSON = (_, item) => (hidden && isObject(item) ? Object.setPrototypeOf(item, null) : item);
  const copy = win.JSON.parse(text, hidden ? hideToJSON : undefined);
  if (win.JSON.stringify(copy) === text) return copy;
  // JSON.rawJSON() can write numbers that JavaScript can't hold, such as a 64-bit id.
  return win.JSON.parse(text, (key, item, { source } = {}) =>
    (typeof item === 'number' && source !== undefined && source !== `${item}`
      ? win.JSON.rawJSON(source) : hideToJSON(key, item)));
}

// ---- Performance timeline ----

// Adds the entry type to the window and returns the function that adds an entry.
function addTimeline(win, replace, installation) {
  // Keep the page's timer from now. A test can swap in a fake clock later.
  const { PerformanceObserver: NativeObserver, setTimeout } = win;
  const { observe, disconnect, takeRecords } = NativeObserver.prototype;
  const native = { observe, disconnect, takeRecords };

  const createEntry = addInterface(win, replace, installation);
  const buffer = [];
  let droppedEntriesCount = 0;

  const registered = new Set(); // The states that observe "tool-call".
  const waiting = new Set(); // The states with entries to deliver.
  let taskQueued = false;

  function queueTask() {
    if (taskQueued) return;
    taskQueued = true;
    setTimeout.call(win, deliver);
  }

  function append(state, entries) {
    if (!entries.length) return;
    state.entries.push(...entries);
    waiting.add(state);
    queueTask();
  }

  function take(state) {
    waiting.delete(state);
    return state.entries.splice(0);
  }

  // The browser delivers its own entries itself, so an observer of "tool-call" and native types can
  // get one callback for each. Each callback counts the dropped entries of its own types.
  function deliver() {
    taskQueued = false;
    for (const state of [...waiting]) {
      const entries = take(state);
      // An earlier callback can have taken them.
      if (!entries.length) continue;
      const options = state.requiresDroppedEntries ? { droppedEntriesCount } : {};
      state.requiresDroppedEntries = false;
      try {
        state.callback.call(state.observer, createEntryList(win, entries), state.observer, options);
      } catch (error) {
        win.reportError(error);
      }
    }
  }

  const methods = {
    observe(options) {
      const state = observers.get(this);
      const { type, entryTypes } = options ?? {};
      const mode = entryTypes === undefined ? 'type' : 'entryTypes';
      const malformed = (type === undefined) === (entryTypes === undefined) ||
        (mode === 'entryTypes' && !(isObject(entryTypes) && entryTypes[Symbol.iterator]));
      if (!state || malformed) return Reflect.apply(native.observe, this, arguments);
      if (state.mode && state.mode !== mode) {
        throw new win.DOMException(`Failed to execute 'observe' on 'PerformanceObserver': ` +
          `This observer already used observe({${state.mode}: ...}).`, 'InvalidModificationError');
      }

      if (mode === 'type') {
        if (`${type}` === TYPE) {
          registered.add(state);
          if (options.buffered) append(state, buffer);
        } else {
          Reflect.apply(native.observe, this, arguments);
        }
      } else {
        const types = Array.from(entryTypes, String);
        const others = types.filter(other => other !== TYPE);
        // Only an observer of "tool-call" needs the browser's list here. See supportedEntryTypes below.
        const ours = types.includes(TYPE) || registered.has(state);
        const hasOthers = ours && others.some(other => NativeObserver.supportedEntryTypes.includes(other));
        if (hasOthers || !types.includes(TYPE)) {
          native.observe.call(this, { ...options, entryTypes: others });
        } else {
          // This call replaces the earlier types. Entries that were already queued still arrive.
          append(state, native.takeRecords.call(this));
          native.disconnect.call(this);
        }
        if (types.includes(TYPE)) registered.add(state);
        else if (hasOthers) registered.delete(state);
      }
      state.mode = mode;
      state.requiresDroppedEntries = true;
    },

    disconnect() {
      Reflect.apply(native.disconnect, this, arguments);
      const state = observers.get(this);
      if (!state) return;
      registered.delete(state);
      take(state);
    },

    takeRecords() {
      const records = Reflect.apply(native.takeRecords, this, arguments);
      const state = observers.get(this);
      return state ? records.concat(take(state)) : records;
    },
  };

  // A proxy keeps instanceof, subclasses and the constructor's own checks as they are. A script that
  // saved the constructor earlier still has the browser's own, whose list doesn't have the type.
  let supportedEntryTypes;
  const Observer = new Proxy(NativeObserver, {
    construct(target, args, newTarget) {
      const observer = Reflect.construct(target, args, newTarget);
      observers.set(observer, { observer, callback: args[0], entries: [] });
      return observer;
    },
    get(target, key, receiver) {
      if (key !== 'supportedEntryTypes') return Reflect.get(target, key, receiver);
      // The browser keeps the first list that it returns. An origin trial token further down in the
      // page can still add to it, so this doesn't ask before the page does.
      return (supportedEntryTypes ??= Object.freeze([...target.supportedEntryTypes, TYPE].sort()));
    },
  });

  for (const [name, value] of Object.entries(methods)) replace(NativeObserver.prototype, name, { value });
  replace(NativeObserver.prototype, 'constructor', { value: Observer });
  replace(win, 'PerformanceObserver', { value: Observer });

  return call => {
    const entry = createEntry(call);
    for (const state of registered) append(state, [entry]);
    if (buffer.length < MAX_BUFFER_SIZE) buffer.push(entry);
    else droppedEntriesCount++;
  };
}

// Adds window.PerformanceToolCallTiming and returns the function that makes one.
function addInterface(win, replace, installation) {
  const values = new WeakMap();
  const read = entry => {
    if (!values.has(entry)) throw new TypeError('Illegal invocation');
    return values.get(entry);
  };

  class PerformanceToolCallTiming extends win.PerformanceEntry {
    constructor() {
      throw new TypeError("Failed to construct 'PerformanceToolCallTiming': Illegal constructor");
    }
  }
  const { prototype } = PerformanceToolCallTiming;
  const define = members => Object.defineProperties(prototype, Object.getOwnPropertyDescriptors(members));
  for (const key of ['name', 'entryType', 'startTime', 'duration', 'navigationId', 'status', 'caller', 'callerOrigin']) {
    define({ get [key]() { return read(this)[key]; } });
  }
  define({ toJSON() { return { ...read(this) }; } });
  Object.defineProperty(prototype, Symbol.toStringTag, { value: 'PerformanceToolCallTiming', configurable: true });
  Object.defineProperty(PerformanceToolCallTiming, INSTALLATION, { value: installation });
  replace(win, 'PerformanceToolCallTiming', { value: PerformanceToolCallTiming, writable: true });

  return ({ name, startTime, duration, status }) => {
    const entry = Object.create(prototype);
    values.set(entry, {
      name,
      entryType: TYPE,
      startTime,
      duration,
      // A new mark has the current navigation id. It isn't added to the timeline.
      navigationId: new win.PerformanceMark(TYPE).navigationId ?? 0,
      status,
      // Page script can't know who made a call, and never hears about input that couldn't be read.
      // So the caller is always "unknown", and the status is never "invalid-input".
      caller: 'unknown',
      callerOrigin: null,
    });
    return entry;
  };
}

function createEntryList(win, entries) {
  const sorted = entries.sort((a, b) => a.startTime - b.startTime);
  const filter = (name, type) => sorted.filter(entry =>
    (name === undefined || entry.name === `${name}`) && (type === undefined || entry.entryType === `${type}`));
  const methods = {
    getEntries: () => filter(),
    getEntriesByType: type => filter(undefined, type),
    getEntriesByName: (name, type) => filter(name, type),
  };
  const list = Object.create(win.PerformanceObserverEntryList.prototype);
  for (const [key, value] of Object.entries(methods)) Object.defineProperty(list, key, { value });
  return list;
}

installToolCallTiming();
})();
