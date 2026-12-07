/**
 * Server-Side FactPlus REST API v1.0 Integration (Angola - AGT Electronic Invoicing)
 * Endpoint accepts HTTP POST with JSON payload and server-only `apikey`.
 */

const DEFAULT_FACTPLUS_API_URL = 'https://api.factplus.co.ao';

export type FactPlusDocType =
  | 'factura'
  | 'factura-recibo'
  | 'proforma'
  | 'nota-credito'
  | 'nota-debito';

export type FactPlusAlterStatus =
  | 'sent'
  | 'settled'
  | 'canceled'
  | 'accepted'
  | 'refused'
  | 'draft';

export interface FactPlusApiRawResponse {
  result?: 'success' | 'failure' | string;
  message?: string;
  data?: unknown;
}

export interface FiscalValidationCheck {
  key: string;
  label: string;
  passed: boolean;
  detail: string;
}

export const AGT_EXEMPTION_REASONS: Record<string, string> = {
  M10: 'Isento nos termos da alínea a) do n.º 1 do art.º 12.º do CIVA (Ensino)',
  M11: 'Isento nos termos da alínea b) do n.º 1 do art.º 12.º do CIVA (Assistência)',
  M02: 'Transmissão de bens e serviços não sujeita',
  M00: 'Regime Simplificado / Não Sujeição IVA'
};

export interface LocalFiscalValidationResult {
  valid: boolean;
  checks: FiscalValidationCheck[];
  normalizedIssueDate: string;
  normalizedDueDate: string;
  cleanNif: string;
  taxRate: number;
  exemptionCode: string;
  currency: 'AOA' | 'USD' | 'EUR';
  exchangeRate: number;
  quantity: number;
  unitPrice: number;
  retentionRate: number;
  clientCity: string;
  clientAddress: string;
  itemCode: string;
  observation: string;
}

export interface FinancialRecordInput {
  id: string;
  student_name: string;
  guardian_name: string;
  nif: string;
  class_group: string;
  description: string;
  amount: number;
  payment_method: string;
  status: string;
  invoice_number: string;
  due_date: string;
  created_at?: string;
  factplus_reference?: string | null;
  tax_rate?: number | null;
  tax_exemption_code?: string | null;
  currency?: string | null;
  exchange_rate?: number | null;
  client_address?: string | null;
  client_city?: string | null;
  client_email?: string | null;
  item_code?: string | null;
  quantity?: number | null;
  unit_price?: number | null;
  retention_rate?: number | null;
  factplus_doc_type?: string | null;
  factplus_observation?: string | null;
}

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '[::1]' ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }

  // IPv4 private / link-local ranges
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [, a, b] = ipv4Match.map(Number);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }

  return false;
}

export function resolveFactPlusApiUrl(): string {
  const raw = process.env.FACTPLUS_API_URL?.trim() || DEFAULT_FACTPLUS_API_URL;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('Endereço de ligação FactPlus inválido.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('A ligação FactPlus deve usar HTTPS ou HTTP.');
  }
  if (isPrivateOrLoopbackHost(parsed.hostname)) {
    throw new Error('A ligação FactPlus não pode apontar para endereços internos ou locais.');
  }
  return parsed.toString().replace(/\/$/, '');
}

export function getFactPlusApiKey(): string | null {
  const key = process.env.FACTPLUS_API_KEY?.trim();
  return key && key.length >= 16 ? key : null;
}

export function isFactPlusConfigured(): boolean {
  try {
    resolveFactPlusApiUrl();
    return Boolean(getFactPlusApiKey());
  } catch {
    return false;
  }
}

export function normalizeFactPlusDate(raw?: string | null, fallbackDate?: string): string {
  const today = new Date().toISOString().slice(0, 10);
  const candidate = (raw || '').trim();

  if (/^\d{4}-\d{2}-\d{2}$/.test(candidate)) {
    return candidate;
  }
  if (/^\d{4}-\d{2}-\d{2}T/.test(candidate)) {
    return candidate.slice(0, 10);
  }

  const ptMatch = candidate.match(/^(\d{2})[/-](\d{2})[/-](\d{4})$/);
  if (ptMatch) {
    const [, dd, mm, yyyy] = ptMatch;
    return `${yyyy}-${mm}-${dd}`;
  }

  if (fallbackDate && /^\d{4}-\d{2}-\d{2}/.test(fallbackDate)) {
    return fallbackDate.slice(0, 10);
  }

  return today;
}

export function runLocalFiscalValidation(record: FinancialRecordInput): LocalFiscalValidationResult {
  const today = new Date().toISOString().slice(0, 10);
  const issueDate = normalizeFactPlusDate(record.created_at, today);
  let dueDate = normalizeFactPlusDate(record.due_date, issueDate);
  if (dueDate < issueDate) {
    dueDate = issueDate;
  }

  const cleanNif = String(record.nif || '').replace(/\s+/g, '');
  const nifValid = /^(999999999|\d{9,10})$/.test(cleanNif);
  const numericAmount = Number(record.amount);
  const quantity = Number.isFinite(Number(record.quantity)) && Number(record.quantity) > 0 ? Number(record.quantity) : 1;
  const taxRate = Number.isFinite(Number(record.tax_rate)) && [0, 5, 7, 14].includes(Number(record.tax_rate))
    ? Number(record.tax_rate)
    : 0;
  const rawExemption = String(record.tax_exemption_code || 'M10').trim().toUpperCase();
  const exemptionCode = taxRate === 0 ? (AGT_EXEMPTION_REASONS[rawExemption] ? rawExemption : 'M10') : '';
  const rawCurrency = String(record.currency || 'AOA').trim().toUpperCase();
  const currency: 'AOA' | 'USD' | 'EUR' = rawCurrency === 'USD' || rawCurrency === 'EUR' ? rawCurrency : 'AOA';
  const exchangeRate =
    currency === 'AOA'
      ? 0
      : Number.isFinite(Number(record.exchange_rate)) && Number(record.exchange_rate) > 0
      ? Number(record.exchange_rate)
      : 0;
  const rawUnitPrice =
    Number.isFinite(Number(record.unit_price)) && Number(record.unit_price) > 0
      ? Number(record.unit_price)
      : Number.isFinite(numericAmount) && numericAmount > 0
      ? Number((numericAmount / (quantity * (1 + taxRate / 100))).toFixed(2))
      : 0;
  const retentionRate =
    Number.isFinite(Number(record.retention_rate)) && Number(record.retention_rate) > 0
      ? Number(record.retention_rate)
      : 0;
  const clientCity = (record.client_city || 'Luanda').trim() || 'Luanda';
  const clientAddress = (record.client_address || 'Luanda, Angola').trim() || 'Luanda, Angola';
  const itemCode = (record.item_code || record.invoice_number || 'PROP-EDU').trim();
  const observation =
    (record.factplus_observation || '').trim() ||
    `Criança: ${record.student_name} (${record.class_group}) • Método: ${record.payment_method}`;

  const amountValid = Number.isFinite(numericAmount) && numericAmount > 0 && rawUnitPrice > 0;
  const guardianValid = Boolean(record.guardian_name && record.guardian_name.trim().length >= 2);
  const addressValid = clientAddress.length >= 3 && clientCity.length >= 2;
  const descriptionValid = Boolean(record.description && record.description.trim().length >= 3);
  const invoiceNumValid = Boolean(record.invoice_number && record.invoice_number.trim().length >= 3);
  const datesValid = /^\d{4}-\d{2}-\d{2}$/.test(issueDate) && /^\d{4}-\d{2}-\d{2}$/.test(dueDate);
  const taxValid = taxRate > 0 || Boolean(AGT_EXEMPTION_REASONS[exemptionCode]);

  const checks: FiscalValidationCheck[] = [
    {
      key: 'nif',
      label: 'NIF do Adquirente (AGT)',
      passed: nifValid,
      detail: nifValid
        ? cleanNif === '999999999'
          ? '999999999 (Consumidor Final)'
          : `NIF válido: ${cleanNif}`
        : `NIF "${cleanNif || 'vazio'}" deve conter 9 a 10 dígitos ou 999999999.`
    },
    {
      key: 'client',
      label: 'Titular & Morada Fiscal (AGT)',
      passed: guardianValid && addressValid,
      detail: guardianValid
        ? `${record.guardian_name.trim()} • ${clientAddress}, ${clientCity}`
        : 'Nome e morada do adquirente obrigatórios.'
    },
    {
      key: 'amount',
      label: `Montante & Moeda (${currency})`,
      passed: amountValid,
      detail: amountValid
        ? `${currency} ${numericAmount.toLocaleString('pt-PT', { minimumFractionDigits: 2 })} (${quantity} × ${rawUnitPrice.toLocaleString('pt-PT', { minimumFractionDigits: 2 })})`
        : 'O montante da fatura deve ser superior a zero.'
    },
    {
      key: 'tax',
      label: 'Regime de IVA & Isenção AGT',
      passed: descriptionValid && taxValid,
      detail:
        taxRate === 0
          ? `${record.description.trim()} • IVA 0% (${exemptionCode})`
          : `${record.description.trim()} • IVA ${taxRate}%${retentionRate > 0 ? ` • Retenção ${retentionRate}%` : ''}`
    },
    {
      key: 'dates',
      label: 'Série, Emissão & Vencimento',
      passed: datesValid && invoiceNumValid,
      detail: `${record.invoice_number} • Emissão ${issueDate} • Vencimento ${dueDate}`
    }
  ];

  return {
    valid: checks.every((c) => c.passed),
    checks,
    normalizedIssueDate: issueDate,
    normalizedDueDate: dueDate,
    cleanNif: nifValid ? cleanNif : '999999999',
    taxRate,
    exemptionCode,
    currency,
    exchangeRate,
    quantity,
    unitPrice: rawUnitPrice,
    retentionRate,
    clientCity,
    clientAddress,
    itemCode,
    observation
  };
}

async function callFactPlusEndpoint(payload: Record<string, unknown>): Promise<FactPlusApiRawResponse> {
  const apiKey = getFactPlusApiKey();
  if (!apiKey) {
    throw new Error('A ligação online com a FactPlus não está configurada no servidor.');
  }
  const apiUrl = resolveFactPlusApiUrl();

  const response = await fetch(apiUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify({
      ...payload,
      apikey: apiKey
    }),
    signal: AbortSignal.timeout(12000)
  });

  const text = await response.text();
  let parsed: FactPlusApiRawResponse | null = null;
  try {
    parsed = text ? (JSON.parse(text) as FactPlusApiRawResponse) : null;
  } catch {
    parsed = null;
  }

  if (!response.ok) {
    const errMsg =
      parsed?.message || `FactPlus retornou estado HTTP ${response.status}.`;
    throw new Error(errMsg);
  }

  if (!parsed) {
    throw new Error('Resposta inválida da API FactPlus.');
  }

  return parsed;
}

export function extractFactPlusReference(data: unknown): string | null {
  if (typeof data === 'string' && data.trim()) {
    return data.trim();
  }
  if (Array.isArray(data) && data.length > 0) {
    const first = data[0] as Record<string, unknown> | undefined;
    if (first && typeof first.reference === 'string' && first.reference.trim()) {
      return first.reference.trim();
    }
  }
  if (data && typeof data === 'object') {
    const obj = data as Record<string, unknown>;
    if (typeof obj.reference === 'string' && obj.reference.trim()) {
      return obj.reference.trim();
    }
    if (typeof obj.document_reference === 'string' && obj.document_reference.trim()) {
      return obj.document_reference.trim();
    }
  }
  return null;
}

export async function createFactPlusDocument(
  record: FinancialRecordInput,
  validation: LocalFiscalValidationResult,
  docType: FactPlusDocType = 'factura'
): Promise<{
  success: boolean;
  reference: string | null;
  message: string;
  raw: FactPlusApiRawResponse;
}> {
  const clientPayload: Record<string, string> = {
    name: record.guardian_name.trim(),
    nif: validation.cleanNif,
    city: validation.clientCity,
    address: validation.clientAddress,
    country: 'Angola'
  };
  if (record.client_email && record.client_email.trim()) {
    clientPayload.email = record.client_email.trim();
  }

  const payload = {
    apicall: 'CREATE',
    document: {
      type: docType,
      date: validation.normalizedIssueDate,
      duedate: validation.normalizedDueDate,
      vref: record.invoice_number,
      currency: validation.currency,
      exchange_rate: String(validation.exchangeRate),
      observation: validation.observation,
      retention: String(validation.retentionRate)
    },
    client: clientPayload,
    items: [
      {
        itemcode: validation.itemCode,
        description: `${record.description || 'Mensalidade Escolar'} - ${record.student_name}`,
        price: String(validation.unitPrice),
        quantity: String(validation.quantity),
        tax: String(validation.taxRate),
        discount: '0',
        exemption_code: validation.taxRate === 0 ? validation.exemptionCode : '',
        retention: String(validation.retentionRate)
      }
    ]
  };

  const raw = await callFactPlusEndpoint(payload);
  const success = raw.result === 'success';
  const reference = extractFactPlusReference(raw.data);

  return {
    success,
    reference,
    message:
      raw.message ||
      (success
        ? 'Fatura validada e certificada pela API FactPlus.'
        : 'FactPlus recusou a validação do documento.'),
    raw
  };
}

export async function viewFactPlusDocument(
  reference: string,
  docType?: FactPlusDocType
): Promise<{
  success: boolean;
  reference: string;
  statusText: string | null;
  message: string;
  raw: FactPlusApiRawResponse;
}> {
  const cleanRef = reference.trim();
  if (!cleanRef || cleanRef.length > 80) {
    throw new Error('Referência FactPlus inválida.');
  }

  const documentPayload: Record<string, string> = { reference: cleanRef };
  if (docType) {
    documentPayload.type = docType;
  }

  const raw = await callFactPlusEndpoint({
    apicall: 'VIEW',
    document: documentPayload
  });

  const success = raw.result === 'success';
  let statusText: string | null = null;
  if (raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)) {
    const obj = raw.data as Record<string, unknown>;
    if (typeof obj.status === 'string') statusText = obj.status;
  } else if (Array.isArray(raw.data) && raw.data.length > 0) {
    const first = raw.data[0] as Record<string, unknown>;
    if (first && typeof first.status === 'string') statusText = first.status;
  }

  return {
    success,
    reference: extractFactPlusReference(raw.data) || cleanRef,
    statusText,
    message:
      raw.message ||
      (success
        ? 'Documento encontrado e validado na FactPlus.'
        : 'Documento não encontrado ou inválido na FactPlus.'),
    raw
  };
}

export async function alterFactPlusDocument(
  reference: string,
  docType: 'factura' | 'factura-recibo',
  status: FactPlusAlterStatus,
  reason?: string
): Promise<{
  success: boolean;
  message: string;
  raw: FactPlusApiRawResponse;
}> {
  const raw = await callFactPlusEndpoint({
    apicall: 'ALTER',
    document: {
      reference: reference.trim(),
      type: docType,
      status,
      reason: reason || ''
    }
  });

  return {
    success: raw.result === 'success',
    message: raw.message || 'Estado atualizado na FactPlus.',
    raw
  };
}

export interface FactPlusParsedDocument {
  invoiceNumber: string;
  factplusReference: string | null;
  docType: FactPlusDocType;
  guardianName: string;
  studentName: string;
  nif: string;
  description: string;
  amount: number;
  status: 'Liquidado' | 'Pendente' | 'Aviso Enviado';
  factplusStatus: string;
  issueDate: string;
  dueDate: string;
  currency: 'AOA' | 'USD' | 'EUR';
  taxRate: number;
  taxExemptionCode: string;
  clientAddress: string;
  clientCity: string;
  clientEmail: string | null;
  itemCode: string;
  quantity: number;
  unitPrice: number;
  observation: string | null;
  source: 'factplus-online' | 'saft-ao' | 'csv';
}

function mapDocTypeFromPrefixOrName(rawType: string, invoiceNo?: string): FactPlusDocType {
  const combined = `${rawType} ${invoiceNo || ''}`.trim().toLowerCase();
  if (combined.includes('factura-recibo') || combined.includes('fatura-recibo') || /^fr[\s/-]/i.test(invoiceNo || '')) {
    return 'factura-recibo';
  }
  if (combined.includes('proforma') || /^pp[\s/-]/i.test(invoiceNo || '')) {
    return 'proforma';
  }
  if (combined.includes('credito') || /^nc[\s/-]/i.test(invoiceNo || '')) {
    return 'nota-credito';
  }
  if (combined.includes('debito') || /^nd[\s/-]/i.test(invoiceNo || '')) {
    return 'nota-debito';
  }
  return 'factura';
}

function normalizeStatusFromExternal(
  rawStatus: string,
  docType: FactPlusDocType
): { status: 'Liquidado' | 'Pendente' | 'Aviso Enviado'; factplusStatus: string } {
  const lower = rawStatus.trim().toLowerCase();
  if (lower === 'a' || lower.includes('cancel') || lower.includes('anulad') || lower.includes('refus')) {
    return { status: 'Pendente', factplusStatus: 'Anulada (FactPlus)' };
  }
  if (
    docType === 'factura-recibo' ||
    lower === 'settled' ||
    lower === 'paid' ||
    lower.includes('liquidad') ||
    lower.includes('pago') ||
    lower === 'f'
  ) {
    return { status: 'Liquidado', factplusStatus: 'Certificada FactPlus' };
  }
  if (lower.includes('aviso') || lower.includes('overdue') || lower.includes('vencid')) {
    return { status: 'Aviso Enviado', factplusStatus: 'Certificada FactPlus' };
  }
  return { status: 'Pendente', factplusStatus: 'Certificada FactPlus' };
}

function normalizeNifSafe(raw?: string | null): string {
  const clean = String(raw || '').replace(/\s+/g, '').trim();
  if (/^(999999999|\d{9,10})$/.test(clean)) return clean;
  return '999999999';
}

function parseFlexibleNumber(raw: unknown): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
  if (typeof raw !== 'string') return 0;
  let s = raw.replace(/[^\d.,-]/g, '').trim();
  if (!s) return 0;
  if (s.includes(',') && s.includes('.')) {
    if (s.lastIndexOf(',') > s.lastIndexOf('.')) {
      s = s.replace(/\./g, '').replace(',', '.');
    } else {
      s = s.replace(/,/g, '');
    }
  } else if (s.includes(',')) {
    const parts = s.split(',');
    if (parts[parts.length - 1].length <= 2) {
      s = s.replace(',', '.');
    } else {
      s = s.replace(/,/g, '');
    }
  }
  const num = Number(s);
  return Number.isFinite(num) ? num : 0;
}

function extractFactPlusListArray(data: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(data)) {
    return data.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'));
  }
  if (data && typeof data === 'object') {
    const obj = data as Record<string, unknown>;
    for (const key of ['documents', 'invoices', 'items', 'records', 'list']) {
      if (Array.isArray(obj[key])) {
        return (obj[key] as unknown[]).filter(
          (item): item is Record<string, unknown> => Boolean(item && typeof item === 'object')
        );
      }
    }
    if (obj.reference || obj.number || obj.document_number || obj.vref) {
      return [obj];
    }
  }
  return [];
}

export async function listFactPlusDocuments(
  docType: FactPlusDocType = 'factura'
): Promise<{
  success: boolean;
  message: string;
  documents: FactPlusParsedDocument[];
}> {
  const raw = await callFactPlusEndpoint({
    apicall: 'VIEW',
    document: {
      reference: '',
      type: docType
    }
  });

  const rows = extractFactPlusListArray(raw.data);
  const documents: FactPlusParsedDocument[] = [];

  for (let i = 0; i < rows.length && documents.length < 500; i++) {
    const row = rows[i];
    const clientObj =
      row.client && typeof row.client === 'object' ? (row.client as Record<string, unknown>) : {};
    const itemsArr = Array.isArray(row.items)
      ? (row.items.filter((it): it is Record<string, unknown> => Boolean(it && typeof it === 'object')))
      : [];
    const firstItem = itemsArr[0] || {};

    const rawRef = String(row.reference ?? row.document_reference ?? row.id ?? '').trim();
    const rawNum = String(
      row.vref ?? row.number ?? row.document_number ?? row.invoice_no ?? row.doc_number ?? ''
    ).trim();
    const prefix =
      docType === 'factura-recibo'
        ? 'FR'
        : docType === 'proforma'
        ? 'PP'
        : docType === 'nota-credito'
        ? 'NC'
        : docType === 'nota-debito'
        ? 'ND'
        : 'FT';
    const fallbackYear = new Date().getFullYear();
    const invoiceNumber = rawNum || (rawRef ? `${prefix}-FP/${rawRef}` : `${prefix}-${fallbackYear}/FP-${i + 1}`);

    const amount = parseFlexibleNumber(
      row.total ?? row.gross_total ?? row.amount ?? row.grand_total ?? firstItem.total ?? firstItem.price
    );
    if (amount <= 0) continue;

    const guardianName =
      String(
        clientObj.name ?? row.client_name ?? row.customer_name ?? row.guardian_name ?? 'Encarregado FactPlus'
      ).trim() || 'Encarregado FactPlus';
    const nif = normalizeNifSafe(
      String(clientObj.nif ?? row.client_nif ?? row.nif ?? row.customer_tax_id ?? '999999999')
    );

    const issueDate = normalizeFactPlusDate(
      String(row.date ?? row.issue_date ?? row.created_at ?? '')
    );
    const dueDate = normalizeFactPlusDate(
      String(row.duedate ?? row.due_date ?? issueDate),
      issueDate
    );

    const rawStatus = String(row.status ?? row.document_status ?? '');
    const mappedStatus = normalizeStatusFromExternal(rawStatus, docType);

    const description =
      String(
        firstItem.description ?? row.description ?? row.observation ?? 'Mensalidade / Serviço Escolar'
      ).trim() || 'Mensalidade / Serviço Escolar';
    const qty = Math.max(1, parseFlexibleNumber(firstItem.quantity) || 1);
    const taxRate = [0, 5, 7, 14].includes(parseFlexibleNumber(firstItem.tax))
      ? parseFlexibleNumber(firstItem.tax)
      : 0;
    const unitPrice =
      parseFlexibleNumber(firstItem.price) ||
      Number((amount / (qty * (1 + taxRate / 100))).toFixed(2));
    const rawCurrency = String(row.currency || 'AOA').toUpperCase();
    const currency: 'AOA' | 'USD' | 'EUR' =
      rawCurrency === 'USD' || rawCurrency === 'EUR' ? rawCurrency : 'AOA';

    documents.push({
      invoiceNumber,
      factplusReference: rawRef || null,
      docType,
      guardianName,
      studentName: String(row.student_name ?? guardianName).trim() || guardianName,
      nif,
      description,
      amount,
      status: mappedStatus.status,
      factplusStatus: mappedStatus.factplusStatus,
      issueDate,
      dueDate,
      currency,
      taxRate,
      taxExemptionCode: String(firstItem.exemption_code || (taxRate === 0 ? 'M10' : '')).trim() || 'M10',
      clientAddress: String(clientObj.address ?? row.client_address ?? 'Luanda, Angola').trim() || 'Luanda, Angola',
      clientCity: String(clientObj.city ?? row.client_city ?? 'Luanda').trim() || 'Luanda',
      clientEmail:
        typeof (clientObj.email ?? row.client_email) === 'string' &&
        String(clientObj.email ?? row.client_email).includes('@')
          ? String(clientObj.email ?? row.client_email).trim()
          : null,
      itemCode: String(firstItem.itemcode ?? 'PROP-EDU').trim() || 'PROP-EDU',
      quantity: qty,
      unitPrice,
      observation: typeof row.observation === 'string' && row.observation.trim() ? row.observation.trim() : null,
      source: 'factplus-online'
    });
  }

  return {
    success: raw.result === 'success',
    message:
      raw.message ||
      (documents.length > 0
        ? `${documents.length} documento(s) encontrado(s) na FactPlus.`
        : 'Nenhum documento encontrado na FactPlus para este tipo.'),
    documents
  };
}

export async function sendFactPlusDocument(
  reference: string,
  docType: FactPlusDocType,
  recipient: {
    address: string;
    subject: string;
    message: string;
  }
): Promise<{ success: boolean; message: string; raw: FactPlusApiRawResponse }> {
  const raw = await callFactPlusEndpoint({
    apicall: 'SEND',
    document: {
      reference: reference.trim(),
      type: docType
    },
    recipient: {
      address: recipient.address.trim(),
      subject: recipient.subject.trim(),
      message: recipient.message.trim(),
      copy: '0'
    }
  });

  return {
    success: raw.result === 'success',
    message:
      raw.message ||
      (raw.result === 'success'
        ? `Documento enviado por e-mail para ${recipient.address.trim()} via FactPlus.`
        : 'A FactPlus não conseguiu enviar o e-mail.'),
    raw
  };
}

export async function createFactPlusReceipt(
  reference: string,
  amount: number,
  paymentMethod?: string
): Promise<{ success: boolean; reference: string | null; message: string; raw: FactPlusApiRawResponse }> {
  const raw = await callFactPlusEndpoint({
    apicall: 'RECEIPT',
    document: {
      reference: reference.trim(),
      value: String(amount),
      payment_method: paymentMethod || 'Multicaixa'
    }
  });

  return {
    success: raw.result === 'success',
    reference: extractFactPlusReference(raw.data),
    message: raw.message || 'Recibo emitido na FactPlus.',
    raw
  };
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .trim();
}

function extractXmlTag(block: string, tagName: string): string {
  const regex = new RegExp(`<(?:[a-z0-9_]+:)?${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[a-z0-9_]+:)?${tagName}>`, 'i');
  const match = block.match(regex);
  return match ? decodeXmlEntities(match[1]) : '';
}

function extractXmlBlocks(xml: string, tagName: string): string[] {
  const regex = new RegExp(`<(?:[a-z0-9_]+:)?${tagName}(?:\\s[^>]*)?>[\\s\\S]*?<\\/(?:[a-z0-9_]+:)?${tagName}>`, 'gi');
  return xml.match(regex) ?? [];
}

function splitCsvRow(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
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
  return cells;
}

export function parseFactPlusImportFile(
  filename: string,
  rawContent: string
): { source: 'saft-ao' | 'csv'; documents: FactPlusParsedDocument[] } {
  const content = rawContent.replace(/^\uFEFF/, '').trim();
  if (!content) {
    throw new Error('O ficheiro selecionado está vazio.');
  }
  if (Buffer.byteLength(content, 'utf8') > 5 * 1024 * 1024) {
    throw new Error('O ficheiro excede o limite máximo permitido de 5 MB.');
  }

  const lowerName = filename.toLowerCase();
  const looksLikeXml =
    lowerName.endsWith('.xml') ||
    content.startsWith('<?xml') ||
    content.includes('<AuditFile') ||
    content.includes('<SalesInvoices');

  if (looksLikeXml) {
    // Reject DOCTYPE/ENTITY declarations defensively
    if (/<!DOCTYPE|<!ENTITY/i.test(content)) {
      throw new Error('Ficheiro XML não permitido por conter declarações externas.');
    }

    const customerMap = new Map<
      string,
      { name: string; nif: string; address: string; city: string; email: string | null }
    >();
    for (const custBlock of extractXmlBlocks(content, 'Customer')) {
      const id = extractXmlTag(custBlock, 'CustomerID');
      if (!id) continue;
      customerMap.set(id, {
        name: extractXmlTag(custBlock, 'CompanyName') || 'Cliente FactPlus',
        nif: normalizeNifSafe(extractXmlTag(custBlock, 'CustomerTaxID')),
        address: extractXmlTag(custBlock, 'AddressDetail') || 'Luanda, Angola',
        city: extractXmlTag(custBlock, 'City') || 'Luanda',
        email: extractXmlTag(custBlock, 'Email') || null
      });
    }

    const invoiceBlocks = extractXmlBlocks(content, 'Invoice');
    if (invoiceBlocks.length === 0) {
      throw new Error('Nenhuma fatura encontrada dentro do ficheiro SAF-T (AO) XML.');
    }

    const documents: FactPlusParsedDocument[] = [];
    for (let i = 0; i < invoiceBlocks.length && documents.length < 500; i++) {
      const inv = invoiceBlocks[i];
      const invoiceNumber = extractXmlTag(inv, 'InvoiceNo');
      if (!invoiceNumber) continue;

      const grossTotal = parseFlexibleNumber(extractXmlTag(inv, 'GrossTotal'));
      if (grossTotal <= 0) continue;

      const customerId = extractXmlTag(inv, 'CustomerID');
      const cust = customerMap.get(customerId);
      const rawInvType = extractXmlTag(inv, 'InvoiceType');
      const docType = mapDocTypeFromPrefixOrName(rawInvType, invoiceNumber);
      const rawInvStatus = extractXmlTag(inv, 'InvoiceStatus');
      const mappedStatus = normalizeStatusFromExternal(rawInvStatus, docType);

      const issueDate = normalizeFactPlusDate(extractXmlTag(inv, 'InvoiceDate'));
      const rawHash = extractXmlTag(inv, 'Hash');
      const factplusReference = rawHash && rawHash !== '0' ? rawHash : invoiceNumber;

      const lineBlocks = extractXmlBlocks(inv, 'Line');
      const firstLine = lineBlocks[0] || inv;
      const lineDesc =
        extractXmlTag(firstLine, 'ProductDescription') ||
        extractXmlTag(firstLine, 'Description') ||
        'Mensalidade Escolar';
      const itemCode = extractXmlTag(firstLine, 'ProductCode') || 'PROP-EDU';
      const qty = Math.max(1, parseFlexibleNumber(extractXmlTag(firstLine, 'Quantity')) || 1);
      const taxPct = parseFlexibleNumber(extractXmlTag(firstLine, 'TaxPercentage'));
      const taxRate = [0, 5, 7, 14].includes(taxPct) ? taxPct : 0;
      const exemptionCode =
        taxRate === 0 ? extractXmlTag(firstLine, 'TaxExemptionCode') || 'M10' : '';
      const unitPrice =
        parseFlexibleNumber(extractXmlTag(firstLine, 'UnitPrice')) ||
        Number((grossTotal / (qty * (1 + taxRate / 100))).toFixed(2));

      documents.push({
        invoiceNumber,
        factplusReference,
        docType,
        guardianName: cust?.name || 'Encarregado FactPlus',
        studentName: cust?.name || 'Aluno Importado',
        nif: cust?.nif || '999999999',
        description: lineDesc,
        amount: grossTotal,
        status: mappedStatus.status,
        factplusStatus: mappedStatus.factplusStatus,
        issueDate,
        dueDate: issueDate,
        currency: 'AOA',
        taxRate,
        taxExemptionCode: exemptionCode || 'M10',
        clientAddress: cust?.address || 'Luanda, Angola',
        clientCity: cust?.city || 'Luanda',
        clientEmail: cust?.email || null,
        itemCode,
        quantity: qty,
        unitPrice,
        observation: `Importado de SAF-T (AO) · ${invoiceNumber}`,
        source: 'saft-ao'
      });
    }

    return { source: 'saft-ao', documents };
  }

  // Parse CSV / TSV exported from FactPlus
  const lines = content
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length < 2) {
    throw new Error('O ficheiro CSV deve conter cabeçalho e pelo menos uma linha de fatura.');
  }

  const headerLine = lines[0];
  const semicolonCount = (headerLine.match(/;/g) || []).length;
  const commaCount = (headerLine.match(/,/g) || []).length;
  const tabCount = (headerLine.match(/\t/g) || []).length;
  const delimiter = tabCount > semicolonCount && tabCount > commaCount ? '\t' : semicolonCount >= commaCount ? ';' : ',';

  const normalizeHeader = (h: string) =>
    h
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]/g, '');

  const headers = splitCsvRow(headerLine, delimiter).map(normalizeHeader);
  const findCol = (aliases: string[]): number =>
    headers.findIndex((h) => aliases.some((a) => h === a || h.includes(a)));

  const colInvoice = findCol(['fatura', 'factura', 'documento', 'invoiceno', 'numero', 'doc']);
  const colRef = findCol(['referencia', 'reference', 'hash', 'factplusref']);
  const colGuardian = findCol(['cliente', 'adquirente', 'encarregado', 'customer', 'entidade', 'nome']);
  const colStudent = findCol(['crianca', 'aluno', 'educando', 'student']);
  const colNif = findCol(['nif', 'taxid', 'contribuinte']);
  const colDesc = findCol(['descricao', 'description', 'servico', 'artigo']);
  const colAmount = findCol(['valor', 'montante', 'total', 'amount', 'grosstotal', 'liquido']);
  const colDate = findCol(['emissao', 'data', 'date', 'invoicedate']);
  const colDue = findCol(['vencimento', 'duedate']);
  const colStatus = findCol(['estado', 'status', 'situacao']);
  const colType = findCol(['tipo', 'type', 'serie']);
  const colCurrency = findCol(['moeda', 'currency']);

  if (colAmount === -1) {
    throw new Error('Coluna de valor/montante não encontrada no ficheiro CSV.');
  }

  const documents: FactPlusParsedDocument[] = [];
  for (let i = 1; i < lines.length && documents.length < 500; i++) {
    const cells = splitCsvRow(lines[i], delimiter);
    const amount = parseFlexibleNumber(cells[colAmount]);
    if (amount <= 0) continue;

    const rawInv = colInvoice !== -1 ? cells[colInvoice] : '';
    const rawRef = colRef !== -1 ? cells[colRef] : '';
    const rawType = colType !== -1 ? cells[colType] : '';
    const docType = mapDocTypeFromPrefixOrName(rawType, rawInv);
    const fallbackNum = `${docType === 'factura-recibo' ? 'FR' : docType === 'proforma' ? 'PP' : 'FT'}-FP/${i}`;
    const invoiceNumber = rawInv || rawRef || fallbackNum;
    const rawStatus = colStatus !== -1 ? cells[colStatus] : '';
    const mappedStatus = normalizeStatusFromExternal(rawStatus, docType);
    const guardianName = (colGuardian !== -1 ? cells[colGuardian] : '') || 'Cliente FactPlus';
    const studentName = (colStudent !== -1 ? cells[colStudent] : '') || guardianName;
    const nif = normalizeNifSafe(colNif !== -1 ? cells[colNif] : '999999999');
    const description = (colDesc !== -1 ? cells[colDesc] : '') || 'Mensalidade Escolar';
    const issueDate = normalizeFactPlusDate(colDate !== -1 ? cells[colDate] : '');
    const dueDate = normalizeFactPlusDate(colDue !== -1 ? cells[colDue] : issueDate, issueDate);
    const rawCurr = (colCurrency !== -1 ? cells[colCurrency] : 'AOA').toUpperCase();
    const currency: 'AOA' | 'USD' | 'EUR' =
      rawCurr === 'USD' || rawCurr === 'EUR' ? rawCurr : 'AOA';

    documents.push({
      invoiceNumber,
      factplusReference: rawRef || invoiceNumber,
      docType,
      guardianName,
      studentName,
      nif,
      description,
      amount,
      status: mappedStatus.status,
      factplusStatus: mappedStatus.factplusStatus,
      issueDate,
      dueDate,
      currency,
      taxRate: 0,
      taxExemptionCode: 'M10',
      clientAddress: 'Luanda, Angola',
      clientCity: 'Luanda',
      clientEmail: null,
      itemCode: 'PROP-EDU',
      quantity: 1,
      unitPrice: amount,
      observation: `Importado de ficheiro CSV FactPlus (${filename})`,
      source: 'csv'
    });
  }

  if (documents.length === 0) {
    throw new Error('Nenhuma fatura válida com valor superior a zero foi encontrada no ficheiro.');
  }

  return { source: 'csv', documents };
}
