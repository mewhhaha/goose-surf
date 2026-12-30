# Leads that did not hold

- A short way for a space and the letter after it in `inserttext`: same result in five cases, but Quill x1.00 and CKEditor x0.94 to 1.04.
- No hover check after each frame while typing (`src/web/8-observers.js:998`): Quill x0.92, Slate x1.05. Nothing certain.
- Constructors of derived classes and classes with fields stay out of the register code (`src/es_jit.goose:658`): 200,000 objects take 125 ms plain, 138 with fields, 203 derived. At most 0.4 us each, about 2% of CKEditor's start.
- Property cache thrown away by each collection: removing that check changed nothing. The cache is empty, not out of date.
- Free string places counted as pending text (`text_given`): changing it did nothing. The length of shared strings is what counts.
- Giving CodeMirror time to finish parsing before the first key: no difference.
- Slow clocks in CodeMirror's time checks: 0.2 to 1.4 us a call, far too little to matter.
