import type { DbFinancialRecord } from '../lib/api';

function escapeXml(value: string | number | null | undefined): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function toIsoDate(raw?: string | null): string {
  const fallback = new Date().toISOString().slice(0, 10);
  if (!raw) return fallback;
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 10);
  const pt = trimmed.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (pt) return `${pt[3]}-${pt[2]}-${pt[1]}`;
  return fallback;
}

export function getInvoiceDocTypeCode(invoiceNumber: string): 'FT' | 'FR' | 'PP' | 'FE' {
  const upper = invoiceNumber.trim().toUpperCase();
  if (upper.startsWith('FE')) return 'FE';
  if (upper.startsWith('FR')) return 'FR';
  if (upper.startsWith('PP')) return 'PP';
  return 'FT';
}

export function getInvoiceDocTypeLabel(invoiceNumber: string): string {
  const code = getInvoiceDocTypeCode(invoiceNumber);
  if (code === 'FE') return 'Fatura Eletrónica (FE)';
  if (code === 'FR') return 'Fatura-Recibo';
  if (code === 'PP') return 'Fatura Proforma';
  return 'Fatura';
}

export function buildSaftAoXml(
  records: DbFinancialRecord[],
  options?: { fiscalYear?: number; startDate?: string; endDate?: string }
): string {
  const fiscalYear = options?.fiscalYear || new Date().getFullYear();
  const sortedDates = records
    .map((r) => toIsoDate(r.created_at))
    .sort();
  const startDate = options?.startDate || sortedDates[0] || `${fiscalYear}-01-01`;
  const endDate = options?.endDate || sortedDates[sortedDates.length - 1] || new Date().toISOString().slice(0, 10);
  const generatedDate = new Date().toISOString().slice(0, 10);

  const uniqueCustomers = new Map<
    string,
    { id: string; nif: string; name: string; address: string; city: string }
  >();
  for (const r of records) {
    const nif = (r.nif || '999999999').replace(/\s+/g, '');
    const key = `${nif}::${r.guardian_name}`;
    if (!uniqueCustomers.has(key)) {
      uniqueCustomers.set(key, {
        id: `CLI-${uniqueCustomers.size + 1}`,
        nif,
        name: r.guardian_name || 'Consumidor Final',
        address: r.client_address || 'Luanda',
        city: r.client_city || 'Luanda'
      });
    }
  }

  const totalCredit = records.reduce((sum, r) => sum + Number(r.amount || 0), 0);

  const customersXml = Array.from(uniqueCustomers.values())
    .map(
      (c) => `    <Customer>
      <CustomerID>${escapeXml(c.id)}</CustomerID>
      <AccountID>31110001</AccountID>
      <CustomerTaxID>${escapeXml(c.nif)}</CustomerTaxID>
      <CompanyName>${escapeXml(c.name)}</CompanyName>
      <BillingAddress>
        <AddressDetail>${escapeXml(c.address)}</AddressDetail>
        <City>${escapeXml(c.city)}</City>
        <Country>AO</Country>
      </BillingAddress>
      <SelfBillingIndicator>0</SelfBillingIndicator>
    </Customer>`
    )
    .join('\n');

  const EXEMPTION_REASON_MAP: Record<string, string> = {
    M10: 'Isento nos termos da alínea a) do n.º 1 do art.º 12.º do CIVA (Ensino)',
    M11: 'Isento nos termos da alínea b) do n.º 1 do art.º 12.º do CIVA (Assistência)',
    M02: 'Transmissão de bens e serviços não sujeita',
    M00: 'Regime Simplificado / Não Sujeição IVA'
  };

  const invoicesXml = records
    .map((r) => {
      const nif = (r.nif || '999999999').replace(/\s+/g, '');
      const custKey = `${nif}::${r.guardian_name}`;
      const customerId = uniqueCustomers.get(custKey)?.id || 'CLI-1';
      const issueDate = toIsoDate(r.created_at);
      const grossTotal = Number(r.amount || 0);
      const taxRate = Number.isFinite(Number(r.tax_rate)) ? Number(r.tax_rate) : 0;
      const qty = Number.isFinite(Number(r.quantity)) && Number(r.quantity) > 0 ? Number(r.quantity) : 1;
      const netTotal = taxRate > 0 ? grossTotal / (1 + taxRate / 100) : grossTotal;
      const taxPayable = Math.max(0, grossTotal - netTotal);
      const unitPrice =
        Number.isFinite(Number(r.unit_price)) && Number(r.unit_price) > 0
          ? Number(r.unit_price)
          : netTotal / qty;
      const exemptionCode = taxRate === 0 ? (r.tax_exemption_code || 'M10') : '';
      const exemptionReason =
        EXEMPTION_REASON_MAP[exemptionCode] ||
        'Isento nos termos da alínea a) do n.º 1 do art.º 12.º do CIVA';

      const docType = getInvoiceDocTypeCode(r.invoice_number);
      const saftInvoiceType = docType === 'FE' ? 'FT' : docType;
      const invStatus = r.factplus_status?.includes('Anulada') ? 'A' : 'N';

      const taxXml =
        taxRate === 0
          ? `          <Tax>
            <TaxType>IVA</TaxType>
            <TaxCountryRegion>AO</TaxCountryRegion>
            <TaxCode>ISE</TaxCode>
            <TaxPercentage>0</TaxPercentage>
          </Tax>
          <TaxExemptionReason>${escapeXml(exemptionReason)}</TaxExemptionReason>
          <TaxExemptionCode>${escapeXml(exemptionCode)}</TaxExemptionCode>`
          : `          <Tax>
            <TaxType>IVA</TaxType>
            <TaxCountryRegion>AO</TaxCountryRegion>
            <TaxCode>NOR</TaxCode>
            <TaxPercentage>${taxRate}</TaxPercentage>
          </Tax>`;

      return `      <Invoice>
        <InvoiceNo>${escapeXml(r.invoice_number)}</InvoiceNo>
        <DocumentStatus>
          <InvoiceStatus>${invStatus}</InvoiceStatus>
          <InvoiceStatusDate>${escapeXml(issueDate)}T09:00:00</InvoiceStatusDate>
          <SourceID>Admin</SourceID>
          <SourceBilling>P</SourceBilling>
        </DocumentStatus>
        <Hash>${escapeXml(r.factplus_reference || '0')}</Hash>
        <HashControl>1</HashControl>
        <InvoiceDate>${escapeXml(issueDate)}</InvoiceDate>
        <InvoiceType>${saftInvoiceType}</InvoiceType>
        <SpecialRegimes>
          <SelfBillingIndicator>0</SelfBillingIndicator>
          <CashVATSchemeIndicator>0</CashVATSchemeIndicator>
          <ThirdPartiesBillingIndicator>0</ThirdPartiesBillingIndicator>
        </SpecialRegimes>
        <SourceID>Admin</SourceID>
        <SystemEntryDate>${escapeXml(issueDate)}T09:00:00</SystemEntryDate>
        <CustomerID>${escapeXml(customerId)}</CustomerID>
        <Line>
          <LineNumber>1</LineNumber>
          <ProductCode>${escapeXml(r.item_code || 'PROP-EDU')}</ProductCode>
          <ProductDescription>${escapeXml(`${r.description} — ${r.student_name}`)}</ProductDescription>
          <Quantity>${qty}</Quantity>
          <UnitOfMeasure>UN</UnitOfMeasure>
          <UnitPrice>${unitPrice.toFixed(2)}</UnitPrice>
          <TaxPointDate>${escapeXml(issueDate)}</TaxPointDate>
          <Description>${escapeXml(r.description)}</Description>
          <CreditAmount>${netTotal.toFixed(2)}</CreditAmount>
${taxXml}
        </Line>
        <DocumentTotals>
          <TaxPayable>${taxPayable.toFixed(2)}</TaxPayable>
          <NetTotal>${netTotal.toFixed(2)}</NetTotal>
          <GrossTotal>${grossTotal.toFixed(2)}</GrossTotal>
        </DocumentTotals>
      </Invoice>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<AuditFile xmlns="urn:OECD:StandardAuditFile-Tax:AO_1.01_01">
  <Header>
    <AuditFileVersion>1.01_01</AuditFileVersion>
    <CompanyID>5417208910</CompanyID>
    <TaxRegistrationNumber>5417208910</TaxRegistrationNumber>
    <TaxAccountingBasis>F</TaxAccountingBasis>
    <CompanyName>Jardim Escola da Mayelin</CompanyName>
    <CompanyAddress>
      <AddressDetail>Luanda, Angola</AddressDetail>
      <City>Luanda</City>
      <Country>AO</Country>
    </CompanyAddress>
    <FiscalYear>${fiscalYear}</FiscalYear>
    <StartDate>${escapeXml(startDate)}</StartDate>
    <EndDate>${escapeXml(endDate)}</EndDate>
    <CurrencyCode>AOA</CurrencyCode>
    <DateCreated>${escapeXml(generatedDate)}</DateCreated>
    <TaxEntity>Global</TaxEntity>
    <ProductCompanyTaxID>5417208910</ProductCompanyTaxID>
    <SoftwareValidationNumber>0/AGT</SoftwareValidationNumber>
    <ProductID>Jardim Escola da Mayelin / Portal</ProductID>
    <ProductVersion>1.0.0</ProductVersion>
  </Header>
  <MasterFiles>
${customersXml}
    <Product>
      <ProductType>S</ProductType>
      <ProductCode>PROP-EDU</ProductCode>
      <ProductDescription>Serviços Educativos e Mensalidades Escolares</ProductDescription>
      <ProductNumberCode>PROP-EDU</ProductNumberCode>
    </Product>
    <TaxTable>
      <TaxTableEntry>
        <TaxType>IVA</TaxType>
        <TaxCountryRegion>AO</TaxCountryRegion>
        <TaxCode>ISE</TaxCode>
        <Description>Isento - Ensino / Educação (Regime M10)</Description>
        <TaxPercentage>0</TaxPercentage>
      </TaxTableEntry>
    </TaxTable>
  </MasterFiles>
  <SourceDocuments>
    <SalesInvoices>
      <NumberOfEntries>${records.length}</NumberOfEntries>
      <TotalDebit>0.00</TotalDebit>
      <TotalCredit>${totalCredit.toFixed(2)}</TotalCredit>
${invoicesXml}
    </SalesInvoices>
  </SourceDocuments>
</AuditFile>
`;
}

export function downloadXmlFile(filename: string, xmlContent: string): void {
  const blob = new Blob([xmlContent], { type: 'application/xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function escapeCsvCell(value: string | number | null | undefined): string {
  let str = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

export function buildFinancialLedgerCsv(
  invoices: DbFinancialRecord[],
  expenses: Array<{
    reference_code: string;
    category: string;
    description: string;
    supplier_name: string;
    supplier_nif: string | null;
    amount: number;
    payment_method: string;
    expense_date: string;
    status: string;
  }>
): string {
  const headers = [
    'Tipo',
    'Documento / Referencia',
    'Categoria / Turma',
    'Entidade / Crianca',
    'NIF',
    'Descricao',
    'Metodo',
    'Data / Vencimento',
    'Estado',
    'Valor (Kz)'
  ];

  const rows: string[] = [headers.map(escapeCsvCell).join(';')];

  for (const inv of invoices) {
    rows.push(
      [
        'Receita',
        inv.invoice_number,
        inv.class_group,
        `${inv.student_name} (${inv.guardian_name})`,
        inv.nif,
        inv.description,
        inv.payment_method,
        inv.paid_date || inv.due_date,
        inv.status,
        Number(inv.amount || 0).toFixed(2)
      ]
        .map(escapeCsvCell)
        .join(';')
    );
  }

  for (const exp of expenses) {
    rows.push(
      [
        'Despesa',
        exp.reference_code,
        exp.category,
        exp.supplier_name,
        exp.supplier_nif || '-',
        exp.description,
        exp.payment_method,
        exp.expense_date,
        exp.status,
        (-Math.abs(Number(exp.amount || 0))).toFixed(2)
      ]
        .map(escapeCsvCell)
        .join(';')
    );
  }

  return '\uFEFF' + rows.join('\r\n');
}

export function downloadCsvFile(filename: string, csvContent: string): void {
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

