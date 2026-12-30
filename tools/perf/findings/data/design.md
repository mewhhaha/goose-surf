# One byte form for messages

For `data-object-copy`, `data-worker-buffers` and `data-worker-messages`
(earlier `network-object-copy`, `network-worker-buffers`, `network-worker-messages`).
A throwaway version was built and measured; what it did not cover is said so.

## The form

A native walk over the value writes bytes, and a native reader makes the copy. One tag byte for each value:

- undefined, null, true, false, hole in an array
- whole number (variable length), other number (8 bytes)
- text, 1 or 2 bytes a character, with its length
- object: count, then key and value. A key is text the first time and its index after that
- array, Map, Set, Date, ArrayBuffer (raw bytes), typed array (kind, offset, length, its buffer)
- back reference to an object already written: cycles and shared objects stay as they are
- inside one process, text can be a reference to the string that is there

Everything else makes the walk give up **before anything can be seen from outside**: getters, proxies,
class instances, Blob, File, ports, errors, regular expressions, functions, symbols, depth over 1,000.
Then the present JavaScript runs from the start. So errors, their order, and getters stay with the old code.

## The way between the processes

Today: page, JSON in JSON, host parses, host writes, worker parses twice.

With it: the page sends `#P <w or s><worker id> <length>` and the bytes, on the socket that is there.
The host's native reader sees the frame and tells the host's JavaScript only the id. That keeps
order, open work and the watchdog, and has the native side pass the bytes on as `#B <length> {"t":"packed",...}`,
a frame that pages already read. The host never looks inside.

## The sandbox

Nothing changes. Page processes may read and write their socket. They may not call `recvmsg`,
`memfd_create` or any socket call (`src/ks_sandbox.goose:70`), so shared memory would need descriptors
handed over before the sandbox closes, and a way to map them into the memory of the module.
The socket gives 16 MB there and back in 200 ms (2,800 before), so shared memory is a later step, if ever.

## Order of work

1. **`data-host-read`**, about 10 lines. Halves bursts on its own.
2. **First step of the form: `structuredClone` only**, about 250 lines native and 20 of JavaScript, all in one process.
   80,000 records: 5,325 to 63 ms. The old way stays behind it. MessageChannel inside a page and `history.pushState` can follow.
3. **Page to worker and back** with the `#P` frame, about 100 lines more. Buffers and transfers come with it.
4. Ports, BroadcastChannel, shared workers, service workers, frames of other sites. Not in the throwaway version.
5. Only if it still matters: shared memory for large transfers.

## What can go wrong

- **Order.** Packed and old messages to one worker must stay in order; both must use the same queue. Checked with a mix of both.
- **A worker that is not there yet**, or a page process being renewed: the host holds messages back (`#after`, lazy engines).
  The throwaway version refuses this case. The real one must keep the bytes in that queue.
- **Limits.** Lines from pages are weighed (`too_heavy`) and held back when too many wait (`EVENTS_HIGH`).
  Packed frames need the same count, by bytes and by number of objects.
- **Trust.** The bytes come from a page process that may be taken over. The reader must check every length, index
  and depth, and may only make plain data. The host checks the length and that the worker belongs to the sender.
- **Changed prototypes.** The copy must define own properties, never call a setter; `__proto__` is an ordinary key.
- **Transfer.** Detach only after the whole walk went well.
- **Debugger pauses and terminate** must drop or hold packed messages as they do the others.
- **Memory.** A packed 16 MB message exists for a moment in three processes.

## How it was checked

`copy-check.mjs` sends 74 kinds of values through structuredClone and through a worker and compares with Chromium.
Both builds differ in the same 7 lines and in no other: `arguments` is copied where Chromium throws (2), a Blob shows
its own property `_type` (3), and the check's own printing runs out of stack at depth 900 (2; the clone itself is fine).
The project's own tests were not run on the throwaway version.
