// GramJS keeps the parsed API schema in localStorage and never checks it against the schema it ships with.
// After the schema was raised to layer 236 an old copy would make every new object unreadable, so the copy
// is dropped once per schema version. This module must be imported before GramJS.
const SCHEMA = '236';
try {
  if (localStorage.getItem('bc_schema') !== SCHEMA) {
    localStorage.removeItem('GramJs:apiCache');
    localStorage.setItem('bc_schema', SCHEMA);
  }
} catch {}
