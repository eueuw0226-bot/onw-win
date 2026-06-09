// ONW2 minimal JSON-Schema validator (deliberate subset, zero dependencies).
//
// Supports exactly what schemas/*.schema.json use: type (incl. union arrays),
// enum, const, properties / required / additionalProperties, items,
// minItems / maxItems, minLength / maxLength, pattern, minimum / maximum.
// The same schema files are passed verbatim to `codex exec --output-schema`,
// so they stay strict-mode friendly (every property required, no extras).

export function validate(value, schema, path = "$") {
  const problems = [];
  check(value, schema, path, problems);
  return problems;
}

function typeOf(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

function typeMatches(actual, expected) {
  if (expected === "number") return actual === "number" || actual === "integer";
  return actual === expected;
}

function check(value, schema, path, problems) {
  if (!schema || typeof schema !== "object") return;

  if (schema.type) {
    const actual = typeOf(value);
    const allowed = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!allowed.some((t) => typeMatches(actual, t))) {
      problems.push(`${path}: expected type ${allowed.join("|")}, got ${actual}`);
      return;
    }
  }

  if (schema.enum && !schema.enum.some((v) => deepEqual(v, value))) {
    problems.push(`${path}: value ${JSON.stringify(value)} not in enum ${JSON.stringify(schema.enum)}`);
  }
  if ("const" in schema && !deepEqual(schema.const, value)) {
    problems.push(`${path}: expected const ${JSON.stringify(schema.const)}`);
  }

  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      problems.push(`${path}: string shorter than minLength ${schema.minLength}`);
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      problems.push(`${path}: string longer than maxLength ${schema.maxLength}`);
    }
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) {
      problems.push(`${path}: string does not match pattern ${schema.pattern}`);
    }
  }

  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) {
      problems.push(`${path}: ${value} < minimum ${schema.minimum}`);
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      problems.push(`${path}: ${value} > maximum ${schema.maximum}`);
    }
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      problems.push(`${path}: array shorter than minItems ${schema.minItems}`);
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      problems.push(`${path}: array longer than maxItems ${schema.maxItems}`);
    }
    if (schema.items) {
      value.forEach((item, i) => check(item, schema.items, `${path}[${i}]`, problems));
    }
  }

  if (value && typeof value === "object" && !Array.isArray(value)) {
    const props = schema.properties || {};
    for (const key of schema.required || []) {
      if (!(key in value)) problems.push(`${path}: missing required property "${key}"`);
    }
    for (const [key, sub] of Object.entries(props)) {
      if (key in value) check(value[key], sub, `${path}.${key}`, problems);
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!(key in props)) problems.push(`${path}: unexpected property "${key}"`);
      }
    }
  }
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (typeof a !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => deepEqual(a[k], b[k]));
}
