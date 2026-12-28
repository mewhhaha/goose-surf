namespace codecs;

// NEED_INPUT means the complete slice was consumed. On DRAIN, consume
// produced bytes and submit the unconsumed suffix, possibly empty.
const NEED_INPUT: i64 = 0;
const DRAIN: i64 = 1;
const END: i64 = 2;
const HEADER: i64 = -1;
const CORRUPT: i64 = -2;
const CHECKSUM: i64 = -3;
const TRAILING: i64 = -4;
const DICTIONARY: i64 = -5;
const LIMIT: i64 = -7;
const TRUNCATED: i64 = -8;
const INVALID: i64 = -9;
const CANCELLED: i64 = -10;
const WINDOW_TOO_BIG: i64 = -11;
