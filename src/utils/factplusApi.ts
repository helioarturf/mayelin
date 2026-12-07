/**
 * Tipos da integração FactPlus (Angola - Facturação Electrónica AGT).
 * Todas as operações e validações fiscais são processadas exclusivamente no servidor.
 */

export type FactPlusDocumentType =
  | 'factura'
  | 'factura-recibo'
  | 'proforma'
  | 'nota-credito'
  | 'nota-debito';

export interface FactPlusResponse {
  result: 'success' | 'failure';
  message: string;
  data?: unknown;
}
