export interface ImportedCupidPair {
  man: string;
  woman: string;
}

export interface CupidPairImportResult {
  pairs: ImportedCupidPair[];
  errors: string[];
}

export function parseCupidPairCsv(fileName: string, text: string, maximumPairs: number): CupidPairImportResult {
  const errors: string[] = [];
  if (!fileName.toLowerCase().endsWith('.csv')) errors.push('Select a file with a .csv extension.');
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const rows: Array<{ line: number; cells: string[] }> = [];
  lines.forEach((line, index) => {
    if (!line.trim()) return;
    const cells = parseCsvLine(line);
    if (!cells) errors.push(`Line ${index + 1} contains an unclosed quoted value.`);
    else rows.push({ line: index + 1, cells: cells.map((cell) => cell.trim()) });
  });
  if (errors.length) return { pairs: [], errors };
  if (!rows.length) return { pairs: [], errors: ['The CSV file is empty.'] };

  const first = rows[0].cells.map((cell) => cell.toLowerCase());
  const hasHeader = ['man', 'male', 'male partner'].includes(first[0] ?? '')
    && ['woman', 'female', 'female partner'].includes(first[1] ?? '');
  const dataRows = hasHeader ? rows.slice(1) : rows;
  const pairs: ImportedCupidPair[] = [];
  for (const row of dataRows) {
    const man = row.cells[0] ?? '';
    const woman = row.cells[1] ?? '';
    if (!man || !woman) {
      errors.push(`Line ${row.line} must include the male partner in column 1 and female partner in column 2.`);
      continue;
    }
    pairs.push({ man, woman });
  }
  if (!pairs.length && !errors.length) errors.push('The CSV does not contain any pair rows.');
  if (pairs.length > maximumPairs) errors.push(`The selected format allows at most ${maximumPairs} pairs.`);

  const men = new Set<string>();
  const women = new Set<string>();
  pairs.forEach((pair, index) => {
    const man = pair.man.toLowerCase();
    const woman = pair.woman.toLowerCase();
    if (men.has(man)) errors.push(`Male partner "${pair.man}" is duplicated on CSV row ${index + 1 + Number(hasHeader)}.`);
    if (women.has(woman)) errors.push(`Female partner "${pair.woman}" is duplicated on CSV row ${index + 1 + Number(hasHeader)}.`);
    men.add(man);
    women.add(woman);
  });
  return { pairs: errors.length ? [] : pairs, errors };
}

function parseCsvLine(line: string): string[] | null {
  const cells: string[] = [];
  let value = '';
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === '"') {
      if (quoted && line[index + 1] === '"') {
        value += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (character === ',' && !quoted) {
      cells.push(value);
      value = '';
    } else {
      value += character;
    }
  }
  if (quoted) return null;
  cells.push(value);
  return cells;
}
