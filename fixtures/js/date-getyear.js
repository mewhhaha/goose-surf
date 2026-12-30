// Annex B B.2.4.1 Date.prototype.getYear metadata and behavior.
function descInfo(obj, prop) {
  const d = Object.getOwnPropertyDescriptor(obj, prop);
  if (!d) return null;
  return [typeof d.value, d.value, d.writable, d.enumerable, d.configurable];
}

T(() => typeof Date.prototype.getYear);
T(() => {
  const d = Object.getOwnPropertyDescriptor(Date.prototype, 'getYear');
  return [d.value === Date.prototype.getYear, d.writable, d.enumerable, d.configurable];
});
T(() => descInfo(Date.prototype.getYear, 'length'));
T(() => descInfo(Date.prototype.getYear, 'name'));

// Not a constructor.
T(() => new Date.prototype.getYear());
T(() => Reflect.construct(Date.prototype.getYear, []));

// Non-Date receivers throw TypeError.
T(() => Date.prototype.getYear.call({}));
T(() => Date.prototype.getYear.call(undefined));
T(() => Date.prototype.getYear.call(null));
T(() => Date.prototype.getYear.call(0));
T(() => Date.prototype.getYear.call(Date.prototype));

// NaN time values.
T(() => new Date(NaN).getYear());
T(() => new Date({}).getYear());

// Return values (YearFromTime(LocalTime(t)) - 1900).
T(() => new Date(1899, 0).getYear());
T(() => new Date(1899, 11, 31, 23, 59, 59, 999).getYear());
T(() => new Date(1900, 0).getYear());
T(() => Object.is(new Date(1900, 0).getYear(), 0));
T(() => new Date(1900, 11, 31, 23, 59, 59, 999).getYear());
T(() => new Date(1970, 0).getYear());
T(() => new Date(1970, 11, 31, 23, 59, 59, 999).getYear());
T(() => new Date(2000, 0).getYear());
T(() => new Date(2000, 11, 31, 23, 59, 59, 999).getYear());
T(() => new Date(Date.UTC(2026, 5, 15, 12, 0, 0)).getYear());
T(() => new Date(Date.UTC(0, 5, 15, 12, 0, 0)).getYear());
T(() => new Date(Date.UTC(-100, 5, 15, 12, 0, 0)).getYear());

// Both accessors use the same local calendar, including around DST changes.
T(() => {
  const times = [
    -8640000000000000, Date.UTC(-44, 2, 15), Date.UTC(1899, 0), Date.UTC(1900, 0),
    Date.UTC(1999, 11, 31, 23, 59, 59, 999), Date.UTC(2000, 0), Date.UTC(2026, 0),
    Date.UTC(2026, 2, 29, 1) - 1, Date.UTC(2026, 2, 29, 1),
    Date.UTC(2026, 9, 25, 1) - 1, Date.UTC(2026, 9, 25, 1), 8640000000000000,
  ];
  return times.map(t => {
    const d = new Date(t);
    return d.getYear() === d.getFullYear() - 1900;
  });
});
T(() => Date.prototype.getYear.call(Object.create(Date.prototype)));
T(() => Date.prototype.getYear.call(new Proxy(new Date(0), {})));
