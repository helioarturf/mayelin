import readXlsxFile from 'read-excel-file/node';
import writeXlsxFile from 'write-excel-file/node';
import type { Row, Sheet } from 'write-excel-file/node';

export const MAX_EXCEL_UPLOAD_BYTES = 4 * 1024 * 1024; // 4 MB decoded binary
export const MAX_EXCEL_ROWS = 1000;

export interface ParsedGuardianInput {
  rowNumber: number;
  sheetName: string;
  name: string;
  email: string;
  phone: string;
  nif: string;
  guardianRelationship: string;
  valid: boolean;
  validationError: string | null;
  incompleteFields: string[];
}

export interface ParsedStudentInput {
  rowNumber: number;
  sheetName: string;
  name: string;
  age: string;
  classroomName: string;
  responsibleName: string;
  guardianRelationship: string;
  guardianEmail: string;
  guardianPhone: string;
  guardianNif: string;
  allergies: string[];
  medications: string[];
  valid: boolean;
  validationError: string | null;
  incompleteFields: string[];
}

export interface ParsedWorkbookSummary {
  fileType: 'xlsx' | 'csv';
  sheetsFound: string[];
  guardians: ParsedGuardianInput[];
  students: ParsedStudentInput[];
  warnings: string[];
}

type ColumnRole =
  | 'student_name'
  | 'student_age'
  | 'student_birth_date'
  | 'classroom_name'
  | 'allergies'
  | 'medications'
  | 'guardian_name'
  | 'guardian_relationship'
  | 'guardian_email'
  | 'guardian_phone'
  | 'guardian_nif'
  | 'generic_name';

function normalizeHeader(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  return String(raw)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function cleanText(raw: unknown, maxLen = 160): string {
  if (raw === null || raw === undefined) return '';
  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) return '';
    return raw.toISOString().slice(0, 10);
  }
  return String(raw)
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function formatBirthDateOrAge(raw: unknown): string {
  if (raw === null || raw === undefined || raw === '') return '';
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    const now = new Date();
    let months =
      (now.getFullYear() - raw.getFullYear()) * 12 + (now.getMonth() - raw.getMonth());
    if (now.getDate() < raw.getDate()) months -= 1;
    if (months <= 0) return 'Recém-nascido';
    if (months < 12) return `${months} ${months === 1 ? 'mês' : 'meses'}`;
    const years = Math.floor(months / 12);
    const remMonths = months % 12;
    if (remMonths === 0) return `${years} ${years === 1 ? 'ano' : 'anos'}`;
    return `${years} ${years === 1 ? 'ano' : 'anos'} e ${remMonths} ${remMonths === 1 ? 'mês' : 'meses'}`;
  }
  const text = cleanText(raw, 60);
  if (/^\d+$/.test(text)) {
    const num = Number(text);
    if (num >= 1 && num <= 12) return `${num} ${num === 1 ? 'ano' : 'anos'}`;
  }
  const isoMatch = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) {
    const d = new Date(`${text}T00:00:00Z`);
    if (!Number.isNaN(d.getTime())) return formatBirthDateOrAge(d);
  }
  const ptMatch = text.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (ptMatch) {
    const d = new Date(`${ptMatch[3]}-${ptMatch[2]}-${ptMatch[1]}T00:00:00Z`);
    if (!Number.isNaN(d.getTime())) return formatBirthDateOrAge(d);
  }
  return text;
}

function splitListField(raw: unknown): string[] {
  const text = cleanText(raw, 300);
  if (!text) return [];
  const lower = text.toLowerCase();
  if (
    lower === 'nenhuma' ||
    lower === 'nenhum' ||
    lower === 'sem alergias' ||
    lower === 'sem restricoes' ||
    lower === 'sem restrições' ||
    lower === 'nao' ||
    lower === 'não' ||
    lower === '-' ||
    lower === 'n/a'
  ) {
    return [];
  }
  return text
    .split(/[,;|]+/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0 && item.length <= 80)
    .slice(0, 15);
}

function isValidEmailFormat(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function deriveNameFromEmail(email: string): string {
  const local = email.split('@')[0] || '';
  const cleaned = local.replace(/[._-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  return cleaned.replace(/\b\w/g, (ch) => ch.toUpperCase()).slice(0, 140);
}

function normalizeLookupKey(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function classifyColumn(normalizedHeader: string): ColumnRole | null {
  if (!normalizedHeader) return null;

  if (
    normalizedHeader === 'nome da crianca' ||
    normalizedHeader === 'nome crianca' ||
    normalizedHeader === 'crianca' ||
    normalizedHeader === 'nome do aluno' ||
    normalizedHeader === 'nome aluno' ||
    normalizedHeader === 'aluno' ||
    normalizedHeader === 'estudante' ||
    normalizedHeader === 'nome do estudante' ||
    normalizedHeader === 'student name' ||
    normalizedHeader === 'child name'
  ) {
    return 'student_name';
  }

  if (
    normalizedHeader === 'idade' ||
    normalizedHeader === 'idade da crianca' ||
    normalizedHeader === 'idade do aluno' ||
    normalizedHeader === 'faixa etaria' ||
    normalizedHeader === 'age'
  ) {
    return 'student_age';
  }

  if (
    normalizedHeader === 'data de nascimento' ||
    normalizedHeader === 'data nascimento' ||
    normalizedHeader === 'nascimento' ||
    normalizedHeader === 'birth date' ||
    normalizedHeader === 'dob'
  ) {
    return 'student_birth_date';
  }

  if (
    normalizedHeader === 'turma' ||
    normalizedHeader === 'sala' ||
    normalizedHeader === 'grupo' ||
    normalizedHeader === 'turma sala' ||
    normalizedHeader === 'classe' ||
    normalizedHeader === 'classroom' ||
    normalizedHeader === 'class'
  ) {
    return 'classroom_name';
  }

  if (
    normalizedHeader === 'alergias' ||
    normalizedHeader === 'alergia' ||
    normalizedHeader === 'restricoes' ||
    normalizedHeader === 'restricoes alimentares' ||
    normalizedHeader === 'allergies'
  ) {
    return 'allergies';
  }

  if (
    normalizedHeader === 'medicamentos' ||
    normalizedHeader === 'medicacao' ||
    normalizedHeader === 'remedios' ||
    normalizedHeader === 'medications'
  ) {
    return 'medications';
  }

  if (
    normalizedHeader === 'nome do encarregado' ||
    normalizedHeader === 'nome encarregado' ||
    normalizedHeader === 'encarregado' ||
    normalizedHeader === 'encarregado de educacao' ||
    normalizedHeader === 'responsavel' ||
    normalizedHeader === 'nome do responsavel' ||
    normalizedHeader === 'nome responsavel' ||
    normalizedHeader === 'pai mae' ||
    normalizedHeader === 'pai ou mae' ||
    normalizedHeader === 'guardian' ||
    normalizedHeader === 'guardian name' ||
    normalizedHeader === 'parent name'
  ) {
    return 'guardian_name';
  }

  if (
    normalizedHeader === 'relacao' ||
    normalizedHeader === 'relacao do encarregado' ||
    normalizedHeader === 'relacao encarregado' ||
    normalizedHeader === 'tipo de relacao' ||
    normalizedHeader === 'relacao com a crianca' ||
    normalizedHeader === 'parentesco' ||
    normalizedHeader === 'grau de parentesco' ||
    normalizedHeader === 'vinculo' ||
    normalizedHeader === 'relationship' ||
    normalizedHeader === 'guardian relationship'
  ) {
    return 'guardian_relationship';
  }

  if (
    normalizedHeader === 'e mail do encarregado' ||
    normalizedHeader === 'email do encarregado' ||
    normalizedHeader === 'email encarregado' ||
    normalizedHeader === 'e mail encarregado' ||
    normalizedHeader === 'e mail' ||
    normalizedHeader === 'email' ||
    normalizedHeader === 'correio eletronico' ||
    normalizedHeader === 'guardian email' ||
    normalizedHeader === 'parent email'
  ) {
    return 'guardian_email';
  }

  if (
    normalizedHeader === 'telefone' ||
    normalizedHeader === 'telemovel' ||
    normalizedHeader === 'whatsapp' ||
    normalizedHeader === 'telefone whatsapp' ||
    normalizedHeader === 'telemovel whatsapp' ||
    normalizedHeader === 'contacto' ||
    normalizedHeader === 'contato' ||
    normalizedHeader === 'celular' ||
    normalizedHeader === 'phone' ||
    normalizedHeader === 'telefone do encarregado'
  ) {
    return 'guardian_phone';
  }

  if (
    normalizedHeader === 'nif' ||
    normalizedHeader === 'bi' ||
    normalizedHeader === 'nif bi' ||
    normalizedHeader === 'nif ou bi' ||
    normalizedHeader === 'documento' ||
    normalizedHeader === 'contribuinte' ||
    normalizedHeader === 'bilhete'
  ) {
    return 'guardian_nif';
  }

  if (normalizedHeader === 'nome' || normalizedHeader === 'nome completo' || normalizedHeader === 'name') {
    return 'generic_name';
  }

  return null;
}

export function normalizeGuardianRelationship(raw: unknown): string {
  const cleaned = cleanText(raw, 60);
  if (!cleaned) return '';
  const norm = normalizeLookupKey(cleaned);
  if (norm === 'mae' || norm === 'mother' || norm === 'mama') return 'Mãe';
  if (norm === 'pai' || norm === 'father' || norm === 'papa') return 'Pai';
  if (norm === 'avo') return cleaned.toLowerCase().includes('ô') ? 'Avô' : 'Avó';
  if (norm === 'avoo') return 'Avô';
  if (norm === 'tia') return 'Tia';
  if (norm === 'tio') return 'Tio';
  if (norm === 'irma') return 'Irmã';
  if (norm === 'irmao') return 'Irmão';
  if (norm === 'tutor' || norm === 'tutor legal' || norm === 'responsavel legal') return 'Tutor Legal';
  if (norm === 'madrinha' || norm === 'padrinho' || norm === 'madrinha padrinho') {
    return 'Madrinha / Padrinho';
  }
  if (norm === 'outro' || norm === 'outra') return 'Outro';
  return cleaned;
}

function parseDelimitedText(text: string): unknown[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const lines = clean.split(/\r\n|\n|\r/).filter((line) => line.trim().length > 0);
  if (lines.length === 0) return [];

  const firstLine = lines[0];
  const semicolonCount = (firstLine.match(/;/g) || []).length;
  const commaCount = (firstLine.match(/,/g) || []).length;
  const tabCount = (firstLine.match(/\t/g) || []).length;

  let delimiter = ',';
  if (tabCount > semicolonCount && tabCount > commaCount) delimiter = '\t';
  else if (semicolonCount >= commaCount && semicolonCount > 0) delimiter = ';';

  const rows: string[][] = [];
  for (const line of lines) {
    const cells: string[] = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === delimiter && !inQuotes) {
        cells.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    cells.push(current.trim());
    rows.push(cells);
  }
  return rows;
}

function isHelpSheet(sheetName: string): boolean {
  const norm = normalizeHeader(sheetName);
  return norm === 'instrucoes' || norm === 'instructions' || norm === 'ajuda' || norm === 'leia me';
}

function findHeaderRow(rows: unknown[][]): {
  headerIndex: number;
  columnMap: Map<ColumnRole, number>;
} | null {
  const limit = Math.min(rows.length, 10);
  let bestIdx = -1;
  let bestMap = new Map<ColumnRole, number>();

  for (let r = 0; r < limit; r += 1) {
    const row = rows[r] || [];
    const currentMap = new Map<ColumnRole, number>();
    for (let c = 0; c < row.length; c += 1) {
      const norm = normalizeHeader(row[c]);
      const role = classifyColumn(norm);
      if (role && !currentMap.has(role)) {
        currentMap.set(role, c);
      }
    }
    if (currentMap.size > bestMap.size) {
      bestMap = currentMap;
      bestIdx = r;
    }
  }

  if (bestIdx === -1 || bestMap.size < 1) return null;
  return { headerIndex: bestIdx, columnMap: bestMap };
}

export async function parseExcelOrCsvUpload(
  filename: string,
  contentBase64: string
): Promise<ParsedWorkbookSummary> {
  const lowerName = filename.trim().toLowerCase();
  if (lowerName.endsWith('.xls')) {
    throw new Error(
      'Formato antigo (.xls) não suportado. Guarde a folha no Excel como ".xlsx" (Pasta de Trabalho do Excel) ou ".csv" e tente novamente.'
    );
  }

  const isXlsx = lowerName.endsWith('.xlsx');
  const isCsv = lowerName.endsWith('.csv') || lowerName.endsWith('.tsv') || lowerName.endsWith('.txt');
  if (!isXlsx && !isCsv) {
    throw new Error('Formato de ficheiro inválido. Carregue um ficheiro Excel (.xlsx) ou CSV (.csv).');
  }

  const normalizedBase64 = contentBase64.replace(/^data:[^;]+;base64,/, '').trim();
  if (!normalizedBase64) {
    throw new Error('O ficheiro carregado está vazio.');
  }

  const buffer = Buffer.from(normalizedBase64, 'base64');
  if (buffer.byteLength === 0) {
    throw new Error('Não foi possível ler o conteúdo do ficheiro.');
  }
  if (buffer.byteLength > MAX_EXCEL_UPLOAD_BYTES) {
    throw new Error('O ficheiro excede o limite máximo permitido de 4 MB.');
  }

  const warnings: string[] = [];
  const sheetsToProcess: Array<{ name: string; rows: unknown[][] }> = [];
  let fileType: 'xlsx' | 'csv' = 'xlsx';

  if (isXlsx) {
    // Verify ZIP/XLSX magic signature (PK\x03\x04)
    if (buffer.byteLength < 4 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
      throw new Error('O ficheiro .xlsx parece estar corrompido ou não é um ficheiro Excel válido.');
    }
    const sheets = await readXlsxFile(buffer);
    for (const s of sheets) {
      if (isHelpSheet(s.sheet)) continue;
      sheetsToProcess.push({ name: s.sheet, rows: s.data as unknown[][] });
    }
    fileType = 'xlsx';
  } else {
    const text = buffer.toString('utf8');
    sheetsToProcess.push({ name: 'CSV', rows: parseDelimitedText(text) });
    fileType = 'csv';
  }

  if (sheetsToProcess.length === 0) {
    throw new Error('Nenhuma folha de dados encontrada no ficheiro.');
  }

  const students: ParsedStudentInput[] = [];
  const guardiansMap = new Map<string, ParsedGuardianInput>();
  const sheetsFound: string[] = [];
  let totalProcessedRows = 0;

  for (const sheet of sheetsToProcess) {
    sheetsFound.push(sheet.name);
    const headerInfo = findHeaderRow(sheet.rows);
    if (!headerInfo) {
      warnings.push(
        `Folha "${sheet.name}" ignorada: cabeçalhos esperados não reconhecidos (ex: Nome da Criança, Turma, Idade, Nome do Encarregado, E-mail).`
      );
      continue;
    }

    const { headerIndex, columnMap } = headerInfo;
    const normSheetName = normalizeHeader(sheet.name);
    const sheetHintsGuardian =
      normSheetName.includes('encarregad') ||
      normSheetName.includes('pai') ||
      normSheetName.includes('responsave');

    const hasStudentColumns =
      columnMap.has('student_name') ||
      columnMap.has('classroom_name') ||
      columnMap.has('student_age') ||
      columnMap.has('student_birth_date') ||
      (columnMap.has('generic_name') && columnMap.has('guardian_name') && !sheetHintsGuardian);

    const isGuardianOnlySheet =
      !hasStudentColumns &&
      (sheetHintsGuardian ||
        columnMap.has('guardian_name') ||
        (columnMap.has('generic_name') && columnMap.has('guardian_email')) ||
        columnMap.has('guardian_email'));

    const getCell = (row: unknown[], role: ColumnRole): unknown => {
      const idx = columnMap.get(role);
      return idx !== undefined ? row[idx] : undefined;
    };

    for (let r = headerIndex + 1; r < sheet.rows.length; r += 1) {
      const row = sheet.rows[r] || [];
      const hasAnyValue = row.some((cell) => cleanText(cell, 200).length > 0);
      if (!hasAnyValue) continue;

      totalProcessedRows += 1;
      if (totalProcessedRows > MAX_EXCEL_ROWS) {
        warnings.push(`Limite máximo de ${MAX_EXCEL_ROWS} linhas por importação atingido.`);
        break;
      }

      const excelRowNumber = r + 1;

      if (isGuardianOnlySheet) {
        let gName = cleanText(
          getCell(row, 'guardian_name') ?? getCell(row, 'generic_name'),
          140
        );
        const gRelationship = normalizeGuardianRelationship(getCell(row, 'guardian_relationship'));
        const rawEmail = cleanText(getCell(row, 'guardian_email'), 140).toLowerCase();
        const gPhone = cleanText(getCell(row, 'guardian_phone'), 40);
        const gNif = cleanText(getCell(row, 'guardian_nif'), 40);
        const incompleteFields: string[] = [];

        let gEmail = '';
        if (rawEmail) {
          if (isValidEmailFormat(rawEmail)) {
            gEmail = rawEmail;
          } else {
            incompleteFields.push('E-mail inválido (será gerado provisório)');
          }
        } else {
          incompleteFields.push('E-mail em falta');
        }

        if (!gName) {
          if (gEmail) {
            gName = deriveNameFromEmail(gEmail);
            incompleteFields.push('Nome do encarregado');
          } else if (gPhone) {
            gName = `Encarregado (${gPhone})`;
            incompleteFields.push('Nome do encarregado');
          } else if (gNif) {
            gName = `Encarregado (NIF ${gNif})`;
            incompleteFields.push('Nome do encarregado');
          }
        }

        let valid = true;
        let validationError: string | null = null;
        if (!gName) {
          valid = false;
          validationError = 'Registo sem nome nem contacto identificável.';
        }

        const dedupKey =
          gEmail ||
          (gName
            ? `no-email:${normalizeLookupKey(gName)}|${gPhone || gNif || `${sheet.name}:${excelRowNumber}`}`
            : `row-${sheet.name}-${excelRowNumber}`);
        if (!guardiansMap.has(dedupKey)) {
          guardiansMap.set(dedupKey, {
            rowNumber: excelRowNumber,
            sheetName: sheet.name,
            name: gName,
            email: gEmail,
            phone: gPhone,
            nif: gNif,
            guardianRelationship: gRelationship,
            valid,
            validationError,
            incompleteFields
          });
        }
        continue;
      }

      // Student (or combined Student + Guardian) row
      const rawStName = cleanText(
        getCell(row, 'student_name') ?? getCell(row, 'generic_name'),
        140
      );
      const rawAge = getCell(row, 'student_age');
      const rawBirthDate = getCell(row, 'student_birth_date');
      const parsedAge = formatBirthDateOrAge(rawAge ?? rawBirthDate);
      const rawClassroom = cleanText(getCell(row, 'classroom_name'), 100);
      const stAllergies = splitListField(getCell(row, 'allergies'));
      const stMedications = splitListField(getCell(row, 'medications'));

      let gName = cleanText(getCell(row, 'guardian_name'), 140);
      const gRelationship = normalizeGuardianRelationship(getCell(row, 'guardian_relationship'));
      const rawGEmail = cleanText(getCell(row, 'guardian_email'), 140).toLowerCase();
      const gPhone = cleanText(getCell(row, 'guardian_phone'), 40);
      const gNif = cleanText(getCell(row, 'guardian_nif'), 40);

      let gEmail = '';
      let emailWasInvalid = false;
      if (rawGEmail) {
        if (isValidEmailFormat(rawGEmail)) {
          gEmail = rawGEmail;
        } else {
          emailWasInvalid = true;
        }
      }

      // If this row only has guardian info and zero student fields, register only the guardian
      const hasAnyStudentData = Boolean(
        rawStName ||
          rawClassroom ||
          parsedAge ||
          stAllergies.length > 0 ||
          stMedications.length > 0
      );
      if (!hasAnyStudentData && (gName || gEmail || gPhone || gNif)) {
        const gIncomplete: string[] = [];
        if (!gEmail) {
          gIncomplete.push(emailWasInvalid ? 'E-mail inválido (será gerado provisório)' : 'E-mail em falta');
        }
        if (!gName) {
          gName = gEmail
            ? deriveNameFromEmail(gEmail)
            : gPhone
            ? `Encarregado (${gPhone})`
            : `Encarregado (NIF ${gNif})`;
          gIncomplete.push('Nome do encarregado');
        }
        const dedupKey =
          gEmail || `no-email:${normalizeLookupKey(gName)}|${gPhone || gNif || `${sheet.name}:${excelRowNumber}`}`;
        if (gName && !guardiansMap.has(dedupKey)) {
          guardiansMap.set(dedupKey, {
            rowNumber: excelRowNumber,
            sheetName: sheet.name,
            name: gName,
            email: gEmail,
            phone: gPhone,
            nif: gNif,
            guardianRelationship: gRelationship,
            valid: true,
            validationError: null,
            incompleteFields: gIncomplete
          });
        }
        continue;
      }

      const stIncomplete: string[] = [];
      let stName = rawStName;
      if (!stName) {
        stName = `Criança (Linha ${excelRowNumber})`;
        stIncomplete.push('Nome da criança');
      }

      const stClassroom = rawClassroom || 'A definir';
      if (!rawClassroom) {
        stIncomplete.push('Turma');
      }

      const stAge = parsedAge || 'Não informada';
      if (!parsedAge) {
        stIncomplete.push('Idade');
      }

      if (emailWasInvalid) {
        stIncomplete.push('E-mail do encarregado inválido (ignorado)');
      } else if (!gEmail) {
        stIncomplete.push('E-mail do encarregado');
      }

      let responsibleName = gName;
      if (!responsibleName) {
        if (gEmail) {
          responsibleName = deriveNameFromEmail(gEmail) || 'A definir';
          stIncomplete.push('Nome do encarregado');
        } else {
          responsibleName = 'A definir';
          stIncomplete.push('Encarregado');
        }
      }

      students.push({
        rowNumber: excelRowNumber,
        sheetName: sheet.name,
        name: stName,
        age: stAge,
        classroomName: stClassroom,
        responsibleName,
        guardianRelationship: gRelationship,
        guardianEmail: gEmail,
        guardianPhone: gPhone,
        guardianNif: gNif,
        allergies: stAllergies,
        medications: stMedications,
        valid: true,
        validationError: null,
        incompleteFields: stIncomplete
      });

      const hasGuardianIdentity = Boolean(gEmail || gName || gPhone || gNif);
      if (hasGuardianIdentity) {
        const gIncomplete: string[] = [];
        let resolvedGName = gName;
        if (!resolvedGName) {
          resolvedGName = gEmail
            ? deriveNameFromEmail(gEmail) || 'Encarregado sem nome'
            : gPhone
            ? `Encarregado (${gPhone})`
            : `Encarregado (NIF ${gNif})`;
          gIncomplete.push('Nome do encarregado');
        }
        if (!gEmail) {
          gIncomplete.push(emailWasInvalid ? 'E-mail inválido (será gerado provisório)' : 'E-mail em falta');
        }

        const dedupKey = gEmail || `no-email:${normalizeLookupKey(resolvedGName)}`;
        const existing = guardiansMap.get(dedupKey);
        if (!existing) {
          guardiansMap.set(dedupKey, {
            rowNumber: excelRowNumber,
            sheetName: sheet.name,
            name: resolvedGName,
            email: gEmail,
            phone: gPhone,
            nif: gNif,
            guardianRelationship: gRelationship,
            valid: true,
            validationError: null,
            incompleteFields: gIncomplete
          });
        } else {
          if (!existing.phone && gPhone) existing.phone = gPhone;
          if (!existing.nif && gNif) existing.nif = gNif;
          if (!existing.guardianRelationship && gRelationship) {
            existing.guardianRelationship = gRelationship;
          }
        }
      }
    }
  }

  const guardians = Array.from(guardiansMap.values());
  if (students.length === 0 && guardians.length === 0) {
    throw new Error(
      'Nenhuma linha válida de aluno ou encarregado encontrada. Descarregue o modelo Excel para ver as colunas recomendadas.'
    );
  }

  return {
    fileType,
    sheetsFound,
    guardians,
    students,
    warnings
  };
}

export async function generateStudentsGuardiansTemplateBuffer(
  sampleClassrooms: string[] = []
): Promise<Buffer> {
  const firstClass = sampleClassrooms[0] || 'Maternal I';
  const secondClass = sampleClassrooms[1] || firstClass;

  const headerStyle = {
    fontWeight: 'bold' as const,
    color: '#FFFFFF',
    backgroundColor: '#ED145B'
  };

  const combinedData: Row[] = [
    [
      { value: 'Nome da Criança', ...headerStyle },
      { value: 'Idade', ...headerStyle },
      { value: 'Turma', ...headerStyle },
      { value: 'Alergias', ...headerStyle },
      { value: 'Medicamentos', ...headerStyle },
      { value: 'Nome do Encarregado', ...headerStyle },
      { value: 'Relação do Encarregado', ...headerStyle },
      { value: 'E-mail do Encarregado', ...headerStyle },
      { value: 'Telefone / WhatsApp', ...headerStyle },
      { value: 'NIF / BI', ...headerStyle }
    ],
    [
      { value: 'Lucas Fernandes', type: String },
      { value: '3 anos', type: String },
      { value: firstClass, type: String },
      { value: 'Intolerância à lactose', type: String },
      { value: '', type: String },
      { value: 'Helena Fernandes', type: String },
      { value: 'Mãe', type: String },
      { value: 'helena.fernandes@exemplo.ao', type: String },
      { value: '+244 923 456 789', type: String },
      { value: '5001122334', type: String }
    ],
    [
      { value: 'Inês Baptista', type: String },
      { value: '1 ano e 6 meses', type: String },
      { value: secondClass, type: String },
      { value: 'Nenhuma', type: String },
      { value: '', type: String },
      { value: 'Mateus Baptista', type: String },
      { value: 'Pai', type: String },
      { value: 'mateus.baptista@exemplo.ao', type: String },
      { value: '+244 912 345 678', type: String },
      { value: '004411223LA045', type: String }
    ]
  ];

  const guardiansOnlyData: Row[] = [
    [
      { value: 'Nome do Encarregado', ...headerStyle },
      { value: 'Relação do Encarregado', ...headerStyle },
      { value: 'E-mail do Encarregado', ...headerStyle },
      { value: 'Telefone / WhatsApp', ...headerStyle },
      { value: 'NIF / BI', ...headerStyle }
    ],
    [
      { value: 'Carla Domingos', type: String },
      { value: 'Avó', type: String },
      { value: 'carla.domingos@exemplo.ao', type: String },
      { value: '+244 924 000 111', type: String },
      { value: '5009988776', type: String }
    ]
  ];

  const instructionsData: Row[] = [
    [
      { value: 'Campo / Regra', ...headerStyle },
      { value: 'Como Preencher', ...headerStyle }
    ],
    [
      { value: 'Folha Recomendada', type: String },
      {
        value:
          'Preencha a folha "Alunos e Encarregados" para cadastrar crianças e criar automaticamente as contas dos encarregados.',
        type: String
      }
    ],
    [
      { value: 'Relação do Encarregado', type: String },
      {
        value:
          'Indique o vínculo com a criança (ex: Mãe, Pai, Avó, Avô, Tia, Tio, Tutor Legal, Outro).',
        type: String
      }
    ],
    [
      { value: 'Dados Incompletos', type: String },
      {
        value:
          'Pode cadastrar mesmo com colunas em branco (ex: sem turma, idade, encarregado ou e-mail). Campos vazios serão preenchidos como "A definir" / "Não informada" e podem ser completados depois.',
        type: String
      }
    ],
    [
      { value: 'Conta do Encarregado (Portal dos Pais)', type: String },
      {
        value:
          'Quando informar o E-mail do Encarregado, o sistema cria a conta com a palavra-passe padrão de 1.º acesso (que obriga a definir senha pessoal no primeiro login) e associa o aluno automaticamente.',
        type: String
      }
    ],
    [
      { value: 'Alergias e Medicamentos', type: String },
      { value: 'Separe múltiplos itens por vírgula (ex: Lactose, Amendoim).', type: String }
    ]
  ];

  const sheets: Sheet<Buffer>[] = [
    {
      sheet: 'Alunos e Encarregados',
      data: combinedData,
      columns: [
        { width: 26 },
        { width: 18 },
        { width: 24 },
        { width: 24 },
        { width: 20 },
        { width: 26 },
        { width: 24 },
        { width: 30 },
        { width: 20 },
        { width: 18 }
      ]
    },
    {
      sheet: 'Apenas Encarregados',
      data: guardiansOnlyData,
      columns: [{ width: 28 }, { width: 24 }, { width: 32 }, { width: 22 }, { width: 18 }]
    },
    {
      sheet: 'Instruções',
      data: instructionsData,
      columns: [{ width: 32 }, { width: 78 }]
    }
  ];

  return await writeXlsxFile(sheets).toBuffer();
}
