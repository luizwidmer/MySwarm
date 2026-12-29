// Validate explicit worker equations only, never numbers in arbitrary prose or files.
// Use base-ten integers so prices and large quantities don't lose precision.
type Decimal = { n: bigint; places: number };

function decimal(token: string): Decimal {
  if (!/^-?\d+(?:\.\d+)?$/.test(token)) throw Error('Expected a decimal');
  return { n: BigInt(token.replace('.', '')), places: token.split('.')[1]?.length ?? 0 };
}

function add(a: Decimal, b: Decimal, subtract = false): Decimal {
  const places = Math.max(a.places, b.places);
  const scale = (d: Decimal) => d.n * 10n ** BigInt(places - d.places);
  return { n: scale(a) + (subtract ? -scale(b) : scale(b)), places };
}

function display({ n, places }: Decimal) {
  if (!places) return String(n);
  const digits = (n < 0n ? -n : n).toString().padStart(places + 1, '0');
  const fraction = digits.slice(-places).replace(/0+$/, '');
  return (n < 0n ? '-' : '') + digits.slice(0, -places) + (fraction && '.' + fraction);
}

// The entire expression must parse. No variables, rounding, division or executable code.
function evaluate(text: string): Decimal {
  const tokens = text.match(/\d+(?:\.\d+)?|\S/g) ?? [];
  let i = 0;
  function atom(): Decimal {
    const negative = tokens[i] === '-';
    if (negative) i++;
    let value: Decimal;
    if (tokens[i] === '(') {
      i++;
      value = sum();
      if (tokens[i++] !== ')') throw Error('Unclosed group');
    } else value = decimal(tokens[i++]);
    return negative ? { ...value, n: -value.n } : value;
  }
  function product() {
    let term = atom();
    while (tokens[i] === '*' || tokens[i] === '×') {
      i++;
      const next = atom();
      term = { n: term.n * next.n, places: term.places + next.places };
    }
    return term;
  }
  function sum() {
    let value = product();
    while (tokens[i] === '+' || tokens[i] === '-') {
      const subtract = tokens[i++] === '-';
      value = add(value, product(), subtract);
    }
    return value;
  }
  const value = sum();
  if (i !== tokens.length) throw Error('Unexpected token');
  return value;
}

export function calculationIssue(checks: string[] = []) {
  for (const check of checks) {
    if (check.length > 300) continue;
    // Workers sometimes put two equations on a line or prefix a result with
    // a currency symbol. Parse complete segments, never fragments of prose.
    for (const segment of check.split(/[;\n]/)) {
      const parts = segment.split('=').map((part) => part.trim());
      if (parts.length !== 2 && parts.length !== 3) continue;
      const left = parts.at(-2)!;
      const colon = left.lastIndexOf(':');
      const label = parts.length === 3 ? parts[0] : colon < 0 ? '' : left.slice(0, colon).trim();
      const expression = left.slice(colon + 1).trim();
      const result = /^(?:[$€£]\s*)?(-?\d+(?:\.\d+)?)\.?$/.exec(parts.at(-1)!);
      if (!result || !/[+*×-]/.test(expression) || (parts.length === 3 && (!label || colon >= 0))) continue;
      const reported = result[1];
      try {
        const actual = evaluate(expression);
        if (add(actual, decimal(reported), true).n !== 0n)
          return (
            'Arithmetic mismatch' +
            (label ? ' in ' + label : '') +
            '. ' +
            expression +
            ' evaluates to ' +
            display(actual) +
            ', reported ' +
            reported +
            '. Recheck the source and dependent totals.'
          );
      } catch {
        // Unsupported notation is ordinary worker evidence, not a proven mismatch.
      }
    }
  }
}
