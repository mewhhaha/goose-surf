# Serving DOM members natively

A plan for `members-lost-native`, tried out in a throwaway build. Times are ns for one call, loop included (the loop alone is about 220).

## What is there

`$.lowerDOM(domWatch, ...)` (src/web/5-window.js:232) registers prelude functions. Each gets a number, stored as a negative `tmpl_tier` of its code. When such a function is called, `host_leaf` (src/ks_web.goose:1497) may do the work without a frame. If it returns false, the JavaScript body runs. That is a good general design:

- the body stays the one place that defines behaviour, errors and messages,
- the native side only handles what it is sure of and never throws,
- names, `length` and `toString` of the functions do not change.

What is missing is the native half of numbers 19 to 40, since fbc78a1 removed it with the C JIT.

## Which members matter

Share of all DOM calls, average over 23 cases (Playwright locators, clicks, snapshots and tracing, Testing Library, user-event, axe, jQuery, DOMPurify, Turndown, Readability, morphdom, rrweb, lit), counted in Chromium:

| Members | Share | Today |
| --- | --- | --- |
| NodeList.length, nodeType, tagName, nodeName | 32.8% | native |
| getAttribute, hasAttribute | 6.3% | **lost** |
| parentNode, firstChild, nextSibling, shadowRoot | 12.2% | native |
| matches | 3.7% | wrapper, 4300 |
| ownerDocument, parentElement, documentElement, localName | 8.5% | **lost** |
| namespaceURI, nodeValue, document.head, contains, getRootNode | 5.4% | never registered |
| getComputedStyle, attributes, NamedNodeMap.length | 5.4% | **lost** |
| doctype, defaultView, Attr.name, Attr.value | 5.6% | never registered |

One getByRole().click() makes 37,000 calls, one ariaSnapshot 167,000, one axe.run 655,000.

## The rules for a native member

1. **Receiver.** `this` must be a node wrapper of the kind that the member belongs to (element, text, document). Otherwise return false, and the body throws the right error.
2. **Arguments.** Only strings, and only the exact number. No conversion: a conversion can run page code.
3. **Names.** Lower-case the name for an HTML element in an HTML document. NS_XML_DOC (state bit 32768) tells that an element belongs to an XML document; tagName uses it already. Attribute nodes (kind 2) return false.
4. **Results.** Return existing wrappers through the same function as `firstChild`, so identity holds in each window and world.
5. **Several documents and frames.** Answers that depend on the document (ownerDocument, body, getRootNode) are native only when the root of the node is itself a document. Detached nodes, template contents and shadow trees go to the body, which knows OWNER, HOME_DOC and the hosts.
6. **Changed prototypes.** Nothing to do: the number belongs to the function, so a page that replaces a method calls its own.
7. **No layout, no page code.** Then nothing has to be saved around the call. The compiler enforces a part of this: `matches` did not compile here, because a selector can reach layout.

## Steps, one PR each

| Step | Lines | Result |
| --- | --- | --- |
| 1. `node_leaf` for the lost numbers 19 to 30, 32, 33, 37, called at ks_web.goose:1590 | 80 | getAttribute 2667 to 456, parentElement 1075 to 333, document.body 6200 to 456. 5 getByText 259 to 97 ms, 5 getByRole 513 to 363, 3 role clicks 447 to 355 |
| 2. New numbers: document.head, namespaceURI, nodeValue, data, contains, getRootNode() | 40 | measured together with step 1; contains 2150 to 432, head 4700 to 385 |
| 3. Ask `host_leaf` in the paths that skip it: `get()` for isolated worlds, `jit_get_prop_fill` for getters, JOP_CALL | 45 | getAttribute 456 to 276, getters by 60 to 130. No clear gain for Playwright on top of step 1 |
| 4. matches, closest, querySelector, getElementById, see `selector-method-wrappers` | 60 | matches 4300 to 1367 with two lines of JavaScript |
| 5. defaultView, doctype, activeElement, Attr.name and value | 40 | not tried |

Step 1 gives most of the gain at the least risk. Step 3 is worth it for frameworks, less for the tools.

`ownerDocument`, `getComputedStyle`, `childNodes` and `attributes` were in the C code too. The last three return objects that are kept under a symbol; the C code found them there and gave up when there were none.

## What can go wrong

- A number that is out of step with the list in 5-window.js calls the wrong member. The list and the numbers should get names on both sides.
- `host_leaf` accepts getters only up to a limit (32), which has to grow with new numbers.
- A leaf that allocates a wrapper can start a collection. Do it as `firstChild` does.

## How far it was checked

The throwaway build held steps 1 to 3 and the changes for `building-latched-slow`, `observer-slows-building`, `touched-element-attributes`, `dispatch-walks-ancestors` and `nth-place-forgotten`. In test/playwright-features.mjs with the native host 831 of 845 tests pass in the ordinary build (the 14 others need files or fonts that were not there, or features that are missing) and 830 in the throwaway one. The one more is `builtInNames`, from `building-latched-slow`. The shorter `matches` and the frame experiment came later and did not go through the suite. The Web Platform Tests were not run.
