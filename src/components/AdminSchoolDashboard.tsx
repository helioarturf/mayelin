import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import {
  Search,
  Bell,
  ShieldCheck,
  CheckCircle2,
  AlertCircle,
  Calendar,
  DollarSign,
  CreditCard,
  Download,
  Send,
  Users,
  Building2,
  GraduationCap,
  Settings,
  ArrowUpRight,
  ArrowLeft,
  Plus,
  RefreshCw,
  FileSpreadsheet,
  Activity,
  UserCheck,
  UserX,
  X,
  Printer,
  FileCode,
  SlidersHorizontal,
  Baby,
  DoorOpen,
  Paperclip,
  Upload,
  FileText,
  Layers,
  Wallet,
  TrendingUp,
  TrendingDown,
  Trash2,
  History,
  Clock,
  Ban,
  RotateCcw,
  Pencil,
  KeyRound,
  Copy,
  Mail,
  Phone
} from 'lucide-react';
import { formatEducatorName } from '../utils/formatters';
import {
  buildFinancialLedgerCsv,
  buildSaftAoXml,
  downloadCsvFile,
  downloadXmlFile,
  getInvoiceDocTypeCode,
  getInvoiceDocTypeLabel
} from '../utils/billingExport';
import {
  AnnouncementAttachmentPayload,
  AuthUser,
  BulkImportParseResponse,
  DbAnnouncement,
  DbClassroom,
  DbFinancialExpense,
  DbFinancialRecord,
  DbPickupAuthorization,
  DbStaffMember,
  DbStudent,
  DbVisitAppointment,
  ExpenseCategory,
  FactPlusImportCandidate,
  FactPlusStatusResponse,
  FactPlusValidationResponse,
  FactPlusVerifyReferenceResponse,
  DatabaseResetScope,
  GUARDIAN_RELATIONSHIP_OPTIONS,
  portalApi
} from '../lib/api';
import {
  ClassroomSortMode,
  ClassroomTypeKey,
  groupClassroomsByType,
  sortClassroomsByTypeAndName
} from '../utils/classroomSort';
import BatchEnrollByClassModal from './BatchEnrollByClassModal';

interface AdminSchoolDashboardProps {
  authToken: string;
  currentUser: AuthUser;
  onClose?: () => void;
  headerPortalTarget?: HTMLElement | null;
  onForceLogout?: () => void;
}

type AdminSection = 'overview' | 'classes' | 'finance' | 'hr' | 'comms' | 'settings';
type InvoiceHistoryState = 'pendente' | 'emitida' | 'cancelada';

function getInvoiceHistoryState(record: DbFinancialRecord): InvoiceHistoryState {
  const fpStatusLower = (record.factplus_status || '').toLowerCase();
  if (fpStatusLower.includes('anulada') || fpStatusLower.includes('cancelad')) {
    return 'cancelada';
  }
  const isFactPlusCertified =
    fpStatusLower.includes('certificada') ||
    (fpStatusLower.includes('validada') && !fpStatusLower.includes('não validada'));
  if (record.status === 'Liquidado' || isFactPlusCertified) {
    return 'emitida';
  }
  return 'pendente';
}

function getInvoiceRecordIsoDate(record: DbFinancialRecord): string {
  const raw = (record.created_at || record.due_date || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  const ptMatch = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (ptMatch) return `${ptMatch[3]}-${ptMatch[2]}-${ptMatch[1]}`;
  const due = (record.due_date || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(due)) return due.slice(0, 10);
  const duePt = due.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
  if (duePt) return `${duePt[3]}-${duePt[2]}-${duePt[1]}`;
  return new Date().toISOString().slice(0, 10);
}

function formatIsoDatePt(isoDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate || '—';
  const [y, m, d] = isoDate.split('-');
  return `${d}/${m}/${y}`;
}

export default function AdminSchoolDashboard({
  authToken,
  currentUser,
  onClose,
  headerPortalTarget,
  onForceLogout
}: AdminSchoolDashboardProps) {
  const [activeSection, setActiveSection] = useState<AdminSection>('overview');
  const [searchQuery, setSearchQuery] = useState('');
  const [classTypeFilter, setClassTypeFilter] = useState<'todos' | ClassroomTypeKey>('todos');
  const [classSortMode, setClassSortMode] = useState<ClassroomSortMode>('type_alpha');
  const [notificationOpen, setNotificationOpen] = useState(false);

  // Supabase Live Data States
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [classesList, setClassesList] = useState<DbClassroom[]>([]);
  const [studentsList, setStudentsList] = useState<DbStudent[]>([]);
  const [financialRecords, setFinancialRecords] = useState<DbFinancialRecord[]>([]);
  const [expensesList, setExpensesList] = useState<DbFinancialExpense[]>([]);
  const [expensesSchemaReady, setExpensesSchemaReady] = useState(true);
  const [staffList, setStaffList] = useState<DbStaffMember[]>([]);
  const [announcementsList, setAnnouncementsList] = useState<DbAnnouncement[]>([]);
  const [appointmentsList, setAppointmentsList] = useState<DbVisitAppointment[]>([]);
  const [pickupAuthorizations, setPickupAuthorizations] = useState<DbPickupAuthorization[]>([]);

  // Toast Feedback State
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  };

  // Modals
  const [receiptModalRecord, setReceiptModalRecord] = useState<DbFinancialRecord | null>(null);
  const [saftModalOpen, setSaftModalOpen] = useState(false);
  const [saftScope, setSaftScope] = useState<'todas' | 'liquidadas' | 'factplus'>('todas');
  const [addClassModalOpen, setAddClassModalOpen] = useState(false);
  const [addStudentModalOpen, setAddStudentModalOpen] = useState(false);
  const [batchStudentModalOpen, setBatchStudentModalOpen] = useState(false);
  const [batchStudentInitialClassId, setBatchStudentInitialClassId] = useState<string>('');
  const [addStaffModalOpen, setAddStaffModalOpen] = useState(false);
  const [addInvoiceModalOpen, setAddInvoiceModalOpen] = useState(false);
  const [batchInvoiceModalOpen, setBatchInvoiceModalOpen] = useState(false);
  const [addExpenseModalOpen, setAddExpenseModalOpen] = useState(false);
  const [commsModalOpen, setCommsModalOpen] = useState(false);
  const [deleteClassTarget, setDeleteClassTarget] = useState<DbClassroom | null>(null);
  const [deleteClassStudentMode, setDeleteClassStudentMode] = useState<'unassign' | 'move'>('unassign');
  const [deleteClassMoveTargetId, setDeleteClassMoveTargetId] = useState<string>('');
  const [deletingClass, setDeletingClass] = useState(false);

  // Database Reset State (Settings)
  const [resetDbModalOpen, setResetDbModalOpen] = useState(false);
  const [resetDbScope, setResetDbScope] = useState<DatabaseResetScope>('all_except_self');
  const [resetDbPassword, setResetDbPassword] = useState('');
  const [resetDbConfirmText, setResetDbConfirmText] = useState('');
  const [resetDbError, setResetDbError] = useState<string | null>(null);
  const [resettingDb, setResettingDb] = useState(false);

  // Finance Sub-tabs & Filters
  const [financeSubTab, setFinanceSubTab] = useState<'visao' | 'faturas' | 'historico' | 'despesas' | 'inadimplencia'>('visao');
  const [financeStatusFilter, setFinanceStatusFilter] = useState<'todas' | 'Pendente' | 'Aviso Enviado' | 'Liquidado'>('todas');
  const [financeClassFilter, setFinanceClassFilter] = useState<string>('todas');
  const [historyStateFilter, setHistoryStateFilter] = useState<'todos' | InvoiceHistoryState>('todos');
  const [historyStudentFilter, setHistoryStudentFilter] = useState<string>('todos');
  const [historyQuery, setHistoryQuery] = useState<string>('');
  const [historyDateFrom, setHistoryDateFrom] = useState<string>('');
  const [historyDateTo, setHistoryDateTo] = useState<string>('');
  const [cancelInvoiceTarget, setCancelInvoiceTarget] = useState<DbFinancialRecord | null>(null);
  const [cancelInvoiceReason, setCancelInvoiceReason] = useState('');
  const [cancelingInvoice, setCancelingInvoice] = useState(false);
  const [expenseCategoryFilter, setExpenseCategoryFilter] = useState<string>('todas');
  const [expenseStatusFilter, setExpenseStatusFilter] = useState<'todos' | 'Pago' | 'Agendado' | 'Pendente'>('todos');

  // Form: New Expense
  const todayIsoDate = new Date().toISOString().slice(0, 10);
  const [expCategory, setExpCategory] = useState<ExpenseCategory>('Folha Salarial & Tias');
  const [expDescription, setExpDescription] = useState('');
  const [expSupplierName, setExpSupplierName] = useState('');
  const [expSupplierNif, setExpSupplierNif] = useState('');
  const [expAmount, setExpAmount] = useState('');
  const [expMethod, setExpMethod] = useState('Transferência Bancária (AO06)');
  const [expDate, setExpDate] = useState(todayIsoDate);
  const [expStatus, setExpStatus] = useState<'Pago' | 'Agendado' | 'Pendente'>('Pago');
  const [expNotes, setExpNotes] = useState('');

  // FactPlus Validation & Import States
  const [factPlusStatus, setFactPlusStatus] = useState<FactPlusStatusResponse | null>(null);
  const [validatingInvoiceId, setValidatingInvoiceId] = useState<string | null>(null);
  const [validationResultModal, setValidationResultModal] = useState<FactPlusValidationResponse | null>(null);
  const [verifyRefModalOpen, setVerifyRefModalOpen] = useState(false);
  const [verifyRefInput, setVerifyRefInput] = useState('');
  const [verifyRefDocType, setVerifyRefDocType] = useState<'factura' | 'factura-recibo' | 'proforma'>('factura');
  const [verifyRefRecordId, setVerifyRefRecordId] = useState('');
  const [verifyingRef, setVerifyingRef] = useState(false);
  const [verifyRefResult, setVerifyRefResult] = useState<FactPlusVerifyReferenceResponse | null>(null);

  const [importFactPlusModalOpen, setImportFactPlusModalOpen] = useState(false);
  const [importTab, setImportTab] = useState<'online' | 'file'>('online');
  const [importDocTypes, setImportDocTypes] = useState<Array<'factura' | 'factura-recibo' | 'proforma'>>([
    'factura',
    'factura-recibo',
    'proforma'
  ]);
  const [importCandidates, setImportCandidates] = useState<FactPlusImportCandidate[]>([]);
  const [importSelectedKeys, setImportSelectedKeys] = useState<Set<string>>(new Set());
  const [importStudentOverrides, setImportStudentOverrides] = useState<Record<string, string>>({});
  const [importSearch, setImportSearch] = useState('');
  const [importNotifyParents, setImportNotifyParents] = useState(false);
  const [importWarnings, setImportWarnings] = useState<string[]>([]);
  const [importError, setImportError] = useState<string | null>(null);
  const [importLoading, setImportLoading] = useState(false);
  const [importCommitting, setImportCommitting] = useState(false);
  const [importFileName, setImportFileName] = useState<string | null>(null);
  const [importSourceLabel, setImportSourceLabel] = useState<string | null>(null);
  const [receiptSendEmail, setReceiptSendEmail] = useState('');
  const [sendingReceiptEmail, setSendingReceiptEmail] = useState(false);

  // Form: New Classroom
  const [className, setClassName] = useState('');
  const [classCycle, setClassCycle] = useState('Berçário (4 meses a 1 ano)');
  const [classCapacity, setClassCapacity] = useState(18);
  const [classLeadTeacher, setClassLeadTeacher] = useState('');
  const [classRoom, setClassRoom] = useState('');

  // Form: New Student
  const [studentName, setStudentName] = useState('');
  const [studentClassroom, setStudentClassroom] = useState('');
  const [studentAge, setStudentAge] = useState('');
  const [studentResponsible, setStudentResponsible] = useState('');
  const [studentGuardianRelationship, setStudentGuardianRelationship] = useState('');
  const [studentGuardianPhone, setStudentGuardianPhone] = useState('');
  const [studentGuardianEmail, setStudentGuardianEmail] = useState('');
  const [studentAllergies, setStudentAllergies] = useState('');

  // Form: Edit Student
  const [editStudentTarget, setEditStudentTarget] = useState<DbStudent | null>(null);
  const [editStudentName, setEditStudentName] = useState('');
  const [editStudentClassroom, setEditStudentClassroom] = useState('');
  const [editStudentAge, setEditStudentAge] = useState('');
  const [editStudentResponsible, setEditStudentResponsible] = useState('');
  const [editStudentGuardianRelationship, setEditStudentGuardianRelationship] = useState('');
  const [editStudentGuardianPhone, setEditStudentGuardianPhone] = useState('');
  const [editStudentGuardianEmail, setEditStudentGuardianEmail] = useState('');
  const [editStudentAllergies, setEditStudentAllergies] = useState('');

  // Excel Bulk Import (Students & Guardians)
  const [excelImportModalOpen, setExcelImportModalOpen] = useState(false);
  const [excelFileName, setExcelFileName] = useState<string | null>(null);
  const [excelParsing, setExcelParsing] = useState(false);
  const [excelCommitting, setExcelCommitting] = useState(false);
  const [excelDownloadingTemplate, setExcelDownloadingTemplate] = useState(false);
  const [excelError, setExcelError] = useState<string | null>(null);
  const [excelParsedData, setExcelParsedData] = useState<BulkImportParseResponse | null>(null);
  const [excelSelectedStudentKeys, setExcelSelectedStudentKeys] = useState<Set<string>>(new Set());
  const [excelSelectedGuardianKeys, setExcelSelectedGuardianKeys] = useState<Set<string>>(new Set());
  const [excelClassroomOverrides, setExcelClassroomOverrides] = useState<Record<string, string>>({});
  const [excelStudentRelOverrides, setExcelStudentRelOverrides] = useState<Record<string, string>>({});
  const [excelStudentPhoneOverrides, setExcelStudentPhoneOverrides] = useState<Record<string, string>>({});
  const [excelGuardianRelOverrides, setExcelGuardianRelOverrides] = useState<Record<string, string>>({});
  const [excelBulkTargetClassId, setExcelBulkTargetClassId] = useState<string>('');
  const [excelCreateGuardianAccounts, setExcelCreateGuardianAccounts] = useState(true);
  const [excelPreviewTab, setExcelPreviewTab] = useState<'students' | 'guardians'>('students');

  // Form: New Staff / Guardian Account
  const [newStaffName, setNewStaffName] = useState('');
  const [newStaffEmail, setNewStaffEmail] = useState('');
  const [newStaffPhone, setNewStaffPhone] = useState('');
  const [newStaffPassword, setNewStaffPassword] = useState('');
  const [newStaffUseDefaultPassword, setNewStaffUseDefaultPassword] = useState(true);
  const [newStaffRequireChange, setNewStaffRequireChange] = useState(true);
  const [newStaffNif, setNewStaffNif] = useState('');
  const [newStaffGuardianRelationship, setNewStaffGuardianRelationship] = useState('');
  const [newStaffRole, setNewStaffRole] = useState<
    'Educadora (Tia)' | 'Pais' | 'Direcção Pedagógica' | 'Direcção Geral' | 'Portaria' | 'SPO'
  >('Educadora (Tia)');

  // Institutional Default First-Login Password (authenticated Direcção Geral only)
  const [defaultStaffPassword, setDefaultStaffPassword] = useState<string>('');
  const [defaultPasswordLockedByEnv, setDefaultPasswordLockedByEnv] = useState(false);
  const [rotatingDefaultPassword, setRotatingDefaultPassword] = useState(false);

  // Form: Edit Staff / User Account
  const [editStaffTarget, setEditStaffTarget] = useState<DbStaffMember | null>(null);
  const [editStaffName, setEditStaffName] = useState('');
  const [editStaffEmail, setEditStaffEmail] = useState('');
  const [editStaffPhone, setEditStaffPhone] = useState('');
  const [editStaffNif, setEditStaffNif] = useState('');
  const [editStaffGuardianRelationship, setEditStaffGuardianRelationship] = useState('');
  const [editStaffPassword, setEditStaffPassword] = useState('');
  const [editStaffResetDefault, setEditStaffResetDefault] = useState(false);
  const [editStaffRole, setEditStaffRole] = useState<
    'Educadora (Tia)' | 'Pais' | 'Direcção Pedagógica' | 'Direcção Geral' | 'Portaria' | 'SPO'
  >('Educadora (Tia)');

  // Form: New Invoice
  const defaultIsoDueDate = (() => {
    const d = new Date();
    d.setDate(d.getDate() + 10);
    return d.toISOString().slice(0, 10);
  })();
  const [invStudentId, setInvStudentId] = useState('');
  const [invStudentName, setInvStudentName] = useState('');
  const [invGuardianName, setInvGuardianName] = useState('');
  const [invNif, setInvNif] = useState('');
  const [invClassGroup, setInvClassGroup] = useState('');
  const [invDocPrefix, setInvDocPrefix] = useState<'FT' | 'FR' | 'PP' | 'FE'>('FT');
  const [invElectronicMode, setInvElectronicMode] = useState(false);
  const [invInitialStatus, setInvInitialStatus] = useState<'Pendente' | 'Liquidado'>('Pendente');
  const [invFactPlusDocType, setInvFactPlusDocType] = useState<'factura' | 'factura-recibo' | 'proforma'>('factura');
  const [invClientAddress, setInvClientAddress] = useState('Luanda, Angola');
  const [invClientCity, setInvClientCity] = useState('Luanda');
  const [invClientEmail, setInvClientEmail] = useState('');
  const [invItemCode, setInvItemCode] = useState('PROP-EDU');
  const [invQuantity, setInvQuantity] = useState('1');
  const [invCurrency, setInvCurrency] = useState<'AOA' | 'USD' | 'EUR'>('AOA');
  const [invTaxRate, setInvTaxRate] = useState<number>(0);
  const [invTaxExemptionCode, setInvTaxExemptionCode] = useState('M10');
  const [invRetentionRate, setInvRetentionRate] = useState<number>(0);
  const [invObservation, setInvObservation] = useState('');
  const [invDescription, setInvDescription] = useState('Mensalidade Escolar');
  const [invAmount, setInvAmount] = useState('150000');
  const [invMethod, setInvMethod] = useState('Multicaixa Express (MCX)');
  const [invDueDate, setInvDueDate] = useState(defaultIsoDueDate);

  // Form: Batch Monthly Tuition
  const defaultMonthDesc = (() => {
    const label = new Date().toLocaleDateString('pt-PT', { month: 'long', year: 'numeric' });
    return `Mensalidade ${label.charAt(0).toUpperCase()}${label.slice(1)}`;
  })();
  const [batchClassFilter, setBatchClassFilter] = useState('todas');
  const [batchDocPrefix, setBatchDocPrefix] = useState<'FT' | 'FR' | 'PP' | 'FE'>('FT');
  const [batchDescription, setBatchDescription] = useState(defaultMonthDesc);
  const [batchAmount, setBatchAmount] = useState('150000');
  const [batchMethod, setBatchMethod] = useState('Multicaixa Express (MCX)');
  const [batchDueDate, setBatchDueDate] = useState(defaultIsoDueDate);

  // Form: New Announcement
  const [annTitle, setAnnTitle] = useState('');
  const [annContent, setAnnContent] = useState('');
  const [annTarget, setAnnTarget] = useState<'todos' | 'pais' | 'educadoras'>('todos');
  const [annPriority, setAnnPriority] = useState<'normal' | 'importante' | 'urgente'>('normal');
  const [annChannels, setAnnChannels] = useState<string[]>(['App Push', 'E-mail']);
  const [annAuthReq, setAnnAuthReq] = useState(false);
  const [annAttachment, setAnnAttachment] = useState<AnnouncementAttachmentPayload | null>(null);
  const [annAttachmentError, setAnnAttachmentError] = useState<string | null>(null);
  const [downloadingAnnId, setDownloadingAnnId] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [data, fpStatus, defaultPwdRes] = await Promise.all([
        portalApi.getAdminOverview(authToken),
        portalApi.getFactPlusStatus(authToken).catch(() => null),
        portalApi.getDefaultStaffPassword(authToken).catch(() => null)
      ]);
      const sortedClasses = sortClassroomsByTypeAndName(data.classrooms, 'type_alpha');
      setClassesList(sortedClasses);
      setStudentsList(data.students);
      setFinancialRecords(data.financialRecords);
      setExpensesList(data.expenses ?? []);
      setExpensesSchemaReady(data.expensesSchemaReady !== false);
      setStaffList(data.staffList);
      setAnnouncementsList(data.announcements);
      setAppointmentsList(data.appointments);
      setPickupAuthorizations(data.pickupAuthorizations);
      if (fpStatus) {
        setFactPlusStatus(fpStatus);
      }
      if (defaultPwdRes?.defaultPassword) {
        setDefaultStaffPassword(defaultPwdRes.defaultPassword);
        setDefaultPasswordLockedByEnv(Boolean(defaultPwdRes.lockedByEnv));
      }

      if (sortedClasses.length > 0 && !studentClassroom) {
        setStudentClassroom(sortedClasses[0].name);
      }
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : 'Erro ao carregar dados do Supabase.'
      );
    } finally {
      setLoading(false);
    }
  }, [authToken]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  // Real Aggregated Metrics
  const metrics = useMemo(() => {
    const totalStudents = studentsList.length;
    const totalCapacity = classesList.reduce((acc, c) => acc + (c.capacity || 0), 0);
    const occupancyPct = totalCapacity > 0 ? Math.round((totalStudents / totalCapacity) * 100) : 0;
    const activeStaffCount = staffList.filter((s) => s.status === 'Ativo' && s.role !== 'pais').length;
    const totalStaffCount = staffList.length;
    const totalBilled = financialRecords.reduce((acc, r) => acc + Number(r.amount || 0), 0);
    const totalPaid = financialRecords
      .filter((r) => r.status === 'Liquidado')
      .reduce((acc, r) => acc + Number(r.amount || 0), 0);
    const totalPending = Math.max(0, totalBilled - totalPaid);
    const paidPct = totalBilled > 0 ? Math.round((totalPaid / totalBilled) * 100) : 0;
    const pendingCount = financialRecords.filter((r) => r.status !== 'Liquidado').length;
    const totalExpensesPaid = expensesList
      .filter((e) => e.status === 'Pago')
      .reduce((acc, e) => acc + Number(e.amount || 0), 0);
    const totalExpensesCommitted = expensesList
      .filter((e) => e.status !== 'Pago')
      .reduce((acc, e) => acc + Number(e.amount || 0), 0);
    const netCashBalance = totalPaid - totalExpensesPaid;
    const pendingPickups = pickupAuthorizations.filter((p) => p.status === 'Pendente').length;
    const pendingAppointments = appointmentsList.filter((a) => a.status === 'Agendada').length;

    return {
      totalStudents,
      totalCapacity,
      occupancyPct,
      activeStaffCount,
      totalStaffCount,
      totalBilled,
      totalPaid,
      totalPending,
      paidPct,
      pendingCount,
      totalExpensesPaid,
      totalExpensesCommitted,
      netCashBalance,
      pendingPickups,
      pendingAppointments
    };
  }, [studentsList, classesList, staffList, financialRecords, expensesList, pickupAuthorizations, appointmentsList]);

  const groupedAllClassrooms = useMemo(
    () => groupClassroomsByType(classesList),
    [classesList]
  );

  // Search & Type Filters + Canonical Classroom Ordering
  const filteredClasses = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = classesList.filter((c) => {
      if (classTypeFilter !== 'todos') {
        const groupMatch = groupedAllClassrooms.find((g) => g.key === classTypeFilter);
        if (!groupMatch || !groupMatch.items.some((item) => item.id === c.id)) return false;
      }
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.lead_teacher.toLowerCase().includes(q) ||
        c.cycle.toLowerCase().includes(q)
      );
    });
    return sortClassroomsByTypeAndName(list, classSortMode);
  }, [classesList, groupedAllClassrooms, classTypeFilter, classSortMode, searchQuery]);

  const groupedFilteredClasses = useMemo(
    () => groupClassroomsByType(filteredClasses),
    [filteredClasses]
  );

  const filteredStudents = useMemo(() => {
    if (!searchQuery.trim()) return studentsList;
    const q = searchQuery.toLowerCase();
    return studentsList.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.classroom_name.toLowerCase().includes(q) ||
        s.responsible_name.toLowerCase().includes(q) ||
        (s.guardian_relationship || '').toLowerCase().includes(q) ||
        (s.guardian_phone || '').toLowerCase().includes(q)
    );
  }, [studentsList, searchQuery]);

  const filteredFinance = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return financialRecords.filter((f) => {
      if (financeStatusFilter !== 'todas' && f.status !== financeStatusFilter) return false;
      if (financeClassFilter !== 'todas' && f.class_group !== financeClassFilter) return false;
      if (!q) return true;
      return (
        f.student_name.toLowerCase().includes(q) ||
        f.guardian_name.toLowerCase().includes(q) ||
        f.nif.includes(q) ||
        f.invoice_number.toLowerCase().includes(q) ||
        f.description.toLowerCase().includes(q)
      );
    });
  }, [financialRecords, searchQuery, financeStatusFilter, financeClassFilter]);

  const historyStudentOptions = useMemo(() => {
    const names = new Set<string>();
    for (const st of studentsList) {
      if (st.name.trim()) names.add(st.name.trim());
    }
    for (const rec of financialRecords) {
      if (rec.student_name.trim()) names.add(rec.student_name.trim());
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b, 'pt'));
  }, [studentsList, financialRecords]);

  const historyInvoicesAll = useMemo(() => {
    return financialRecords
      .map((record) => ({
        record,
        historyState: getInvoiceHistoryState(record),
        isoDate: getInvoiceRecordIsoDate(record)
      }))
      .sort((a, b) => {
        const tA = new Date(a.record.created_at || a.isoDate).getTime() || 0;
        const tB = new Date(b.record.created_at || b.isoDate).getTime() || 0;
        return tB - tA;
      });
  }, [financialRecords]);

  const historyCounts = useMemo(() => {
    let pendente = 0;
    let emitida = 0;
    let cancelada = 0;
    for (const item of historyInvoicesAll) {
      if (item.historyState === 'pendente') pendente += 1;
      else if (item.historyState === 'emitida') emitida += 1;
      else cancelada += 1;
    }
    return {
      todos: historyInvoicesAll.length,
      pendente,
      emitida,
      cancelada
    };
  }, [historyInvoicesAll]);

  const filteredHistoryInvoices = useMemo(() => {
    const q = (historyQuery.trim() || searchQuery.trim()).toLowerCase();
    return historyInvoicesAll.filter(({ record, historyState, isoDate }) => {
      if (historyStateFilter !== 'todos' && historyState !== historyStateFilter) return false;
      if (historyStudentFilter !== 'todos' && record.student_name.trim() !== historyStudentFilter) {
        return false;
      }
      if (historyDateFrom && isoDate < historyDateFrom) return false;
      if (historyDateTo && isoDate > historyDateTo) return false;
      if (!q) return true;
      return (
        record.student_name.toLowerCase().includes(q) ||
        record.guardian_name.toLowerCase().includes(q) ||
        record.invoice_number.toLowerCase().includes(q) ||
        record.nif.toLowerCase().includes(q) ||
        record.description.toLowerCase().includes(q) ||
        (record.factplus_reference || '').toLowerCase().includes(q)
      );
    });
  }, [
    historyInvoicesAll,
    historyStateFilter,
    historyStudentFilter,
    historyQuery,
    searchQuery,
    historyDateFrom,
    historyDateTo
  ]);

  const filteredHistoryStats = useMemo(() => {
    let totalAmount = 0;
    let emitidaAmount = 0;
    let pendenteAmount = 0;
    let canceladaAmount = 0;
    let emitidaCount = 0;
    let pendenteCount = 0;
    let canceladaCount = 0;

    for (const { record, historyState } of filteredHistoryInvoices) {
      const amt = Number(record.amount || 0);
      totalAmount += amt;
      if (historyState === 'emitida') {
        emitidaAmount += amt;
        emitidaCount += 1;
      } else if (historyState === 'pendente') {
        pendenteAmount += amt;
        pendenteCount += 1;
      } else {
        canceladaAmount += amt;
        canceladaCount += 1;
      }
    }

    return {
      totalCount: filteredHistoryInvoices.length,
      totalAmount,
      emitidaCount,
      emitidaAmount,
      pendenteCount,
      pendenteAmount,
      canceladaCount,
      canceladaAmount
    };
  }, [filteredHistoryInvoices]);

  const certifiedInvoicesCount = useMemo(
    () =>
      financialRecords.filter(
        (f) => f.factplus_status?.includes('Certificada') || f.factplus_status?.includes('Validada')
      ).length,
    [financialRecords]
  );

  const saftFilteredRecords = useMemo(() => {
    if (saftScope === 'liquidadas') {
      return financialRecords.filter((r) => r.status === 'Liquidado');
    }
    if (saftScope === 'factplus') {
      return financialRecords.filter(
        (r) => r.factplus_status?.includes('Certificada') || r.factplus_status?.includes('Validada')
      );
    }
    return financialRecords;
  }, [financialRecords, saftScope]);

  const filteredExpenses = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return expensesList.filter((e) => {
      if (expenseCategoryFilter !== 'todas' && e.category !== expenseCategoryFilter) return false;
      if (expenseStatusFilter !== 'todos' && e.status !== expenseStatusFilter) return false;
      if (!q) return true;
      return (
        e.description.toLowerCase().includes(q) ||
        e.supplier_name.toLowerCase().includes(q) ||
        e.reference_code.toLowerCase().includes(q) ||
        e.category.toLowerCase().includes(q)
      );
    });
  }, [expensesList, searchQuery, expenseCategoryFilter, expenseStatusFilter]);

  const expensesByCategory = useMemo(() => {
    const grouped = new Map<string, number>();
    let grandTotal = 0;
    for (const e of expensesList) {
      const amt = Number(e.amount || 0);
      grandTotal += amt;
      grouped.set(e.category, (grouped.get(e.category) || 0) + amt);
    }
    return Array.from(grouped.entries())
      .map(([category, total]) => ({
        category,
        total,
        pct: grandTotal > 0 ? Math.round((total / grandTotal) * 100) : 0
      }))
      .sort((a, b) => b.total - a.total);
  }, [expensesList]);

  const classroomFinancialSummary = useMemo(() => {
    const groups = new Map<string, { name: string; enrolled: number; billed: number; paid: number; pending: number }>();
    for (const c of classesList) {
      groups.set(c.name, { name: c.name, enrolled: c.enrolled || 0, billed: 0, paid: 0, pending: 0 });
    }
    for (const rec of financialRecords) {
      const key = rec.class_group || 'Outras / Avulso';
      const entry = groups.get(key) || { name: key, enrolled: 0, billed: 0, paid: 0, pending: 0 };
      const amt = Number(rec.amount || 0);
      entry.billed += amt;
      if (rec.status === 'Liquidado') {
        entry.paid += amt;
      } else {
        entry.pending += amt;
      }
      groups.set(key, entry);
    }
    return Array.from(groups.values()).map((row) => ({
      ...row,
      collectionPct: row.billed > 0 ? Math.round((row.paid / row.billed) * 100) : 0
    }));
  }, [classesList, financialRecords]);

  const collectionsQueue = useMemo(() => {
    const parseDue = (raw: string): Date | null => {
      const trimmed = (raw || '').trim();
      const pt = trimmed.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
      if (pt) return new Date(Number(pt[3]), Number(pt[2]) - 1, Number(pt[1]));
      const iso = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
      if (iso) return new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
      return null;
    };
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    return financialRecords
      .filter((r) => r.status !== 'Liquidado')
      .map((r) => {
        const due = parseDue(r.due_date);
        const diffDays = due ? Math.floor((today.getTime() - due.getTime()) / (1000 * 60 * 60 * 24)) : 0;
        return { record: r, daysOverdue: diffDays };
      })
      .sort((a, b) => b.daysOverdue - a.daysOverdue);
  }, [financialRecords]);

  const filteredStaff = useMemo(() => {
    if (!searchQuery.trim()) return staffList;
    const q = searchQuery.toLowerCase();
    return staffList.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.title.toLowerCase().includes(q) ||
        s.department.toLowerCase().includes(q) ||
        s.access_level.toLowerCase().includes(q) ||
        s.email.toLowerCase().includes(q)
    );
  }, [staffList, searchQuery]);

  // Action Handlers
  const handleCreateClassroom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!className.trim() || !classLeadTeacher.trim()) return;
    setSubmitting(true);
    try {
      const { classroom } = await portalApi.createClassroom(authToken, {
        name: className.trim(),
        cycle: classCycle,
        capacity: Number(classCapacity) || 18,
        leadTeacher: classLeadTeacher.trim(),
        room: classRoom.trim() || 'Pavilhão Infantil'
      });
      setClassesList((prev) => sortClassroomsByTypeAndName([...prev, classroom], 'type_alpha'));
      if (!studentClassroom) setStudentClassroom(classroom.name);
      setClassName('');
      setClassLeadTeacher('');
      setClassRoom('');
      setAddClassModalOpen(false);
      showToast(`Turma "${classroom.name}" gravada com sucesso no Supabase!`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao criar turma.');
    } finally {
      setSubmitting(false);
    }
  };

  const openDeleteClassModal = (cls: DbClassroom) => {
    const otherClasses = sortClassroomsByTypeAndName<DbClassroom>(
      classesList.filter((c) => c.id !== cls.id),
      'type_alpha'
    );
    setDeleteClassTarget(cls);
    setDeleteClassStudentMode('unassign');
    setDeleteClassMoveTargetId(otherClasses[0]?.id || '');
  };

  const handleDeleteClassroom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deleteClassTarget) return;

    const enrolledStudentsCount = studentsList.filter(
      (s) => s.classroom_id === deleteClassTarget.id || s.classroom_name === deleteClassTarget.name
    ).length;

    const targetClassroomId =
      enrolledStudentsCount > 0 && deleteClassStudentMode === 'move' && deleteClassMoveTargetId
        ? deleteClassMoveTargetId
        : undefined;

    setDeletingClass(true);
    try {
      const res = await portalApi.deleteClassroom(authToken, deleteClassTarget.id, {
        targetClassroomId
      });

      setClassesList((prev) =>
        sortClassroomsByTypeAndName(
          prev
            .filter((c) => c.id !== deleteClassTarget.id)
            .map((c) => (res.targetClassroom && c.id === res.targetClassroom.id ? res.targetClassroom : c)),
          'type_alpha'
        )
      );

      setStudentsList((prev) =>
        prev.map((s) => {
          if (s.classroom_id !== deleteClassTarget.id && s.classroom_name !== deleteClassTarget.name) {
            return s;
          }
          if (res.targetClassroom) {
            return {
              ...s,
              classroom_id: res.targetClassroom.id,
              classroom_name: res.targetClassroom.name,
              cycle: res.targetClassroom.cycle,
              teacher_name: res.targetClassroom.lead_teacher
            };
          }
          return {
            ...s,
            classroom_id: null,
            classroom_name: 'A definir'
          };
        })
      );

      if (studentClassroom === deleteClassTarget.name) {
        setStudentClassroom('');
      }
      if (financeClassFilter === deleteClassTarget.name) {
        setFinanceClassFilter('todas');
      }

      setDeleteClassTarget(null);
      showToast(
        res.reassignedCount > 0
          ? res.targetClassroom
            ? `Turma "${res.deletedName}" eliminada e ${res.reassignedCount} criança(s) transferida(s) para "${res.targetClassroom.name}".`
            : `Turma "${res.deletedName}" eliminada e ${res.reassignedCount} criança(s) marcada(s) como "A definir".`
          : `Turma "${res.deletedName}" eliminada com sucesso.`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao eliminar turma.');
    } finally {
      setDeletingClass(false);
    }
  };

  const handleResetDatabase = async (e: React.FormEvent) => {
    e.preventDefault();
    setResetDbError(null);

    if (resetDbConfirmText.trim().toUpperCase() !== 'ZERAR') {
      setResetDbError('Escreva exatamente ZERAR para confirmar esta ação.');
      return;
    }
    if (!resetDbPassword) {
      setResetDbError('Indique a sua palavra-passe atual.');
      return;
    }

    setResettingDb(true);
    try {
      const result = await portalApi.resetDatabase(authToken, {
        scope: resetDbScope,
        confirmationText: resetDbConfirmText.trim(),
        currentPassword: resetDbPassword
      });

      setResetDbPassword('');
      setResetDbConfirmText('');
      setResetDbModalOpen(false);

      if (result.requiresRelogin) {
        if (onForceLogout) {
          onForceLogout();
        } else if (onClose) {
          onClose();
        }
        return;
      }

      setStudentClassroom('');
      await loadOverview();
      showToast(
        resetDbScope === 'operational'
          ? 'Dados operacionais e matrículas zerados com sucesso!'
          : 'Banco de dados zerado com sucesso (conta atual mantida)!'
      );
    } catch (err) {
      setResetDbError(err instanceof Error ? err.message : 'Erro ao zerar a base de dados.');
    } finally {
      setResettingDb(false);
    }
  };

  const handleCreateStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!studentName.trim()) {
      return;
    }
    setSubmitting(true);
    try {
      const { student } = await portalApi.createStudent(authToken, {
        name: studentName.trim(),
        classroomName: studentClassroom.trim() || undefined,
        age: studentAge.trim() || undefined,
        responsibleName: studentResponsible.trim() || undefined,
        guardianRelationship: studentGuardianRelationship.trim() || undefined,
        guardianPhone: studentGuardianPhone.trim() || undefined,
        guardianEmail: studentGuardianEmail.trim() || undefined,
        allergies: studentAllergies
          .split(',')
          .map((a) => a.trim())
          .filter(Boolean)
      });
      setStudentsList((prev) => [...prev, student]);
      setClassesList((prev) =>
        prev.map((c) => (c.name === student.classroom_name ? { ...c, enrolled: c.enrolled + 1 } : c))
      );
      setStudentName('');
      setStudentAge('');
      setStudentResponsible('');
      setStudentGuardianRelationship('');
      setStudentGuardianPhone('');
      setStudentGuardianEmail('');
      setStudentAllergies('');
      setAddStudentModalOpen(false);
      showToast(
        student.classroom_name === 'A definir'
          ? `Criança "${student.name}" cadastrada (dados incompletos: turma a definir).`
          : `Criança "${student.name}" matriculada na turma ${student.classroom_name}!`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao matricular criança.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenEditStudent = (st: DbStudent) => {
    const linkedUser = st.guardian_user_id
      ? staffList.find((u) => u.id === st.guardian_user_id)
      : undefined;
    setEditStudentTarget(st);
    setEditStudentName(st.name);
    setEditStudentClassroom(st.classroom_name === 'A definir' ? '' : st.classroom_name);
    setEditStudentAge(st.age === 'Não informada' ? '' : st.age);
    setEditStudentResponsible(st.responsible_name === 'A definir' ? '' : st.responsible_name);
    setEditStudentGuardianRelationship(st.guardian_relationship || linkedUser?.guardian_relationship || '');
    setEditStudentGuardianPhone(st.guardian_phone || linkedUser?.phone || '');
    setEditStudentGuardianEmail(
      linkedUser && !linkedUser.email.endsWith('@pendente.local') ? linkedUser.email : ''
    );
    setEditStudentAllergies((st.allergies || []).join(', '));
  };

  const handleUpdateStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editStudentTarget || !editStudentName.trim()) return;
    setSubmitting(true);
    try {
      const { student: updated } = await portalApi.updateStudent(authToken, editStudentTarget.id, {
        name: editStudentName.trim(),
        classroomName: editStudentClassroom.trim() || 'A definir',
        age: editStudentAge.trim() || 'Não informada',
        responsibleName: editStudentResponsible.trim() || 'A definir',
        guardianRelationship: editStudentGuardianRelationship.trim() || undefined,
        guardianPhone: editStudentGuardianPhone.trim(),
        guardianEmail: editStudentGuardianEmail.trim() || undefined,
        allergies: editStudentAllergies
          .split(',')
          .map((a) => a.trim())
          .filter(Boolean)
      });
      await loadOverview();
      setEditStudentTarget(null);
      showToast(`Registo de "${updated.name}" atualizado com sucesso.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao atualizar dados da criança.');
    } finally {
      setSubmitting(false);
    }
  };

  const getExcelRowKey = (sheetName: string, rowNumber: number) => `${sheetName}::${rowNumber}`;

  const openExcelImportModal = () => {
    setExcelError(null);
    setExcelImportModalOpen(true);
  };

  const handleDownloadExcelTemplate = async () => {
    setExcelDownloadingTemplate(true);
    setExcelError(null);
    try {
      await portalApi.downloadBulkImportTemplate(authToken);
      showToast('Modelo Excel descarregado com sucesso.');
    } catch (err) {
      setExcelError(err instanceof Error ? err.message : 'Erro ao descarregar modelo Excel.');
    } finally {
      setExcelDownloadingTemplate(false);
    }
  };

  const handleExcelFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (file.size > 4 * 1024 * 1024) {
      setExcelError('O ficheiro excede o limite máximo permitido de 4 MB.');
      return;
    }

    setExcelParsing(true);
    setExcelError(null);
    setExcelFileName(file.name);

    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === 'string') resolve(reader.result);
          else reject(new Error('Não foi possível ler o ficheiro selecionado.'));
        };
        reader.onerror = () => reject(new Error('Falha ao ler o ficheiro selecionado.'));
        reader.readAsDataURL(file);
      });

      const parsed = await portalApi.parseBulkImportExcel(authToken, {
        filename: file.name,
        contentBase64: dataUrl
      });

      setExcelParsedData(parsed);

      const defaultStudentKeys = new Set<string>();
      for (const st of parsed.students) {
        if (st.valid && !st.alreadyExists) {
          defaultStudentKeys.add(getExcelRowKey(st.sheetName, st.rowNumber));
        }
      }
      setExcelSelectedStudentKeys(defaultStudentKeys);

      const defaultGuardianKeys = new Set<string>();
      for (const g of parsed.guardians) {
        if (g.valid && !g.alreadyExists) {
          defaultGuardianKeys.add(getExcelRowKey(g.sheetName, g.rowNumber));
        }
      }
      setExcelSelectedGuardianKeys(defaultGuardianKeys);
      setExcelClassroomOverrides({});
      setExcelStudentRelOverrides({});
      setExcelStudentPhoneOverrides({});
      setExcelGuardianRelOverrides({});
      setExcelPreviewTab(parsed.students.length > 0 ? 'students' : 'guardians');
    } catch (err) {
      setExcelParsedData(null);
      setExcelSelectedStudentKeys(new Set());
      setExcelSelectedGuardianKeys(new Set());
      setExcelError(err instanceof Error ? err.message : 'Erro ao analisar o ficheiro Excel.');
    } finally {
      setExcelParsing(false);
    }
  };

  const handleCommitExcelImport = async () => {
    if (!excelParsedData) return;

    const selectedGuardians = excelCreateGuardianAccounts
      ? excelParsedData.guardians
          .filter(
            (g) =>
              g.valid &&
              !g.alreadyExists &&
              excelSelectedGuardianKeys.has(getExcelRowKey(g.sheetName, g.rowNumber))
          )
          .map((g) => {
            const key = getExcelRowKey(g.sheetName, g.rowNumber);
            const rel = (excelGuardianRelOverrides[key] ?? g.guardianRelationship ?? '').trim();
            return {
              name: g.name,
              email: g.email,
              phone: g.phone || undefined,
              nif: g.nif || undefined,
              guardianRelationship: rel || undefined
            };
          })
      : [];

    const selectedStudents = excelParsedData.students
      .filter(
        (st) =>
          st.valid &&
          !st.alreadyExists &&
          excelSelectedStudentKeys.has(getExcelRowKey(st.sheetName, st.rowNumber))
      )
      .map((st) => {
        const key = getExcelRowKey(st.sheetName, st.rowNumber);
        const overrideClassId = excelClassroomOverrides[key];
        const overrideCls = overrideClassId
          ? classesList.find((c) => c.id === overrideClassId)
          : undefined;
        const rel = (excelStudentRelOverrides[key] ?? st.guardianRelationship ?? '').trim();
        const phone = (excelStudentPhoneOverrides[key] ?? st.guardianPhone ?? '').trim();
        return {
          name: st.name,
          age: st.age,
          classroomId: overrideCls?.id ?? st.matchedClassroomId ?? undefined,
          classroomName: overrideCls?.name ?? st.matchedClassroomName ?? st.classroomName,
          responsibleName: st.responsibleName,
          guardianRelationship: rel || undefined,
          guardianPhone: phone || undefined,
          guardianEmail: st.guardianEmail || undefined,
          allergies: st.allergies,
          medications: st.medications
        };
      });

    if (selectedGuardians.length === 0 && selectedStudents.length === 0) {
      setExcelError('Selecione pelo menos um aluno ou encarregado válido para importar.');
      return;
    }

    setExcelCommitting(true);
    setExcelError(null);
    try {
      const result = await portalApi.commitBulkImportExcel(authToken, {
        guardians: selectedGuardians,
        students: selectedStudents,
        createGuardianAccounts: excelCreateGuardianAccounts
      });

      await loadOverview();
      setExcelImportModalOpen(false);
      setExcelParsedData(null);
      setExcelFileName(null);
      setExcelSelectedStudentKeys(new Set());
      setExcelSelectedGuardianKeys(new Set());
      setExcelClassroomOverrides({});
      setExcelStudentRelOverrides({});
      setExcelStudentPhoneOverrides({});
      setExcelGuardianRelOverrides({});

      const summaryParts: string[] = [];
      if (result.createdStudentsCount > 0) {
        summaryParts.push(`${result.createdStudentsCount} aluno(s) matriculado(s)`);
      }
      if (result.createdGuardiansCount > 0) {
        summaryParts.push(`${result.createdGuardiansCount} encarregado(s) criado(s)`);
      }
      if (result.provisionalPasswordUsed) {
        summaryParts.push(`1.º acesso com senha padrão (${result.provisionalPasswordUsed})`);
      }
      showToast(
        summaryParts.length > 0
          ? `Importação concluída: ${summaryParts.join(' • ')}.`
          : 'Nenhum novo registo adicionado (duplicados ignorados).'
      );
    } catch (err) {
      setExcelError(err instanceof Error ? err.message : 'Erro ao concluir importação Excel.');
    } finally {
      setExcelCommitting(false);
    }
  };

  const handleRotateDefaultPassword = async () => {
    setRotatingDefaultPassword(true);
    try {
      const res = await portalApi.rotateDefaultStaffPassword(authToken);
      setDefaultStaffPassword(res.defaultPassword);
      setDefaultPasswordLockedByEnv(Boolean(res.lockedByEnv));
      showToast(
        res.lockedByEnv
          ? 'A palavra-passe padrão encontra-se definida na configuração do servidor.'
          : `Nova palavra-passe padrão gerada: ${res.defaultPassword}`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao atualizar palavra-passe padrão.');
    } finally {
      setRotatingDefaultPassword(false);
    }
  };

  const handleCopyDefaultPassword = async () => {
    if (!defaultStaffPassword) return;
    try {
      await navigator.clipboard.writeText(defaultStaffPassword);
      showToast('Palavra-passe padrão copiada para a área de transferência.');
    } catch {
      showToast(`Palavra-passe padrão: ${defaultStaffPassword}`);
    }
  };

  const handleCreateStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newStaffName.trim()) return;
    if (!newStaffUseDefaultPassword && newStaffPassword.length < 8) return;
    setSubmitting(true);
    try {
      const { staff, temporaryPassword, missingEmail } = await portalApi.createStaff(authToken, {
        name: newStaffName.trim(),
        email: newStaffEmail.trim() || undefined,
        phone: newStaffPhone.trim() || undefined,
        password: newStaffUseDefaultPassword ? undefined : newStaffPassword,
        useDefaultPassword: newStaffUseDefaultPassword,
        requirePasswordChange: newStaffUseDefaultPassword ? true : newStaffRequireChange,
        accessRole: newStaffRole,
        guardianRelationship: newStaffRole === 'Pais' ? newStaffGuardianRelationship.trim() || undefined : undefined,
        nif: newStaffNif.trim() || undefined
      });
      setStaffList((prev) => [staff, ...prev]);
      if (temporaryPassword) {
        setDefaultStaffPassword(temporaryPassword);
      }
      setNewStaffName('');
      setNewStaffEmail('');
      setNewStaffPhone('');
      setNewStaffPassword('');
      setNewStaffUseDefaultPassword(true);
      setNewStaffRequireChange(true);
      setNewStaffNif('');
      setNewStaffGuardianRelationship('');
      setAddStaffModalOpen(false);
      showToast(
        missingEmail
          ? `Cadastro incompleto de ${staff.name} guardado sem e-mail. Pode completar o e-mail mais tarde em "Editar".`
          : temporaryPassword
          ? `Conta de ${staff.name} criada com a palavra-passe padrão (${temporaryPassword}). Será exigida nova senha no 1.º login.`
          : newStaffRole === 'Educadora (Tia)'
          ? `Educadora cadastrada como "${staff.name}" com o prefixo "Tia"!`
          : `Conta de ${staff.name} criada no Supabase.`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao criar utilizador.');
    } finally {
      setSubmitting(false);
    }
  };

  const deriveStaffAccessRole = (
    staff: DbStaffMember
  ): 'Educadora (Tia)' | 'Pais' | 'Direcção Pedagógica' | 'Direcção Geral' | 'Portaria' | 'SPO' => {
    if (staff.role === 'educador') return 'Educadora (Tia)';
    if (staff.role === 'pais') return 'Pais';
    const meta = `${staff.access_level || ''} ${staff.department || ''} ${staff.title || ''}`.toLowerCase();
    if (meta.includes('pedagóg') || meta.includes('pedagog') || meta.includes('coordena')) {
      return 'Direcção Pedagógica';
    }
    if (meta.includes('portaria') || meta.includes('segurança')) {
      return 'Portaria';
    }
    if (meta.includes('spo') || meta.includes('psicologia')) {
      return 'SPO';
    }
    return 'Direcção Geral';
  };

  const handleOpenEditStaff = (staff: DbStaffMember) => {
    setEditStaffTarget(staff);
    setEditStaffName(staff.name);
    setEditStaffEmail(staff.email.endsWith('@pendente.local') ? '' : staff.email);
    setEditStaffPhone(staff.phone || '');
    setEditStaffNif(staff.nif || '');
    setEditStaffGuardianRelationship(staff.guardian_relationship || '');
    setEditStaffPassword('');
    setEditStaffResetDefault(false);
    setEditStaffRole(deriveStaffAccessRole(staff));
  };

  const handleUpdateStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editStaffTarget || !editStaffName.trim()) return;
    if (!editStaffResetDefault && editStaffPassword.trim().length > 0 && editStaffPassword.trim().length < 8) {
      showToast('A nova palavra-passe deve ter pelo menos 8 caracteres.');
      return;
    }

    setSubmitting(true);
    try {
      const { staff: updated, temporaryPassword } = await portalApi.updateStaff(authToken, editStaffTarget.id, {
        name: editStaffName.trim(),
        email: editStaffEmail.trim() || undefined,
        accessRole: editStaffRole,
        guardianRelationship: editStaffRole === 'Pais' ? editStaffGuardianRelationship.trim() || undefined : undefined,
        nif: editStaffNif.trim(),
        phone: editStaffPhone.trim(),
        password: editStaffResetDefault ? undefined : editStaffPassword.trim() || undefined,
        resetToDefaultPassword: editStaffResetDefault
      });
      setStaffList((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      if (temporaryPassword) {
        setDefaultStaffPassword(temporaryPassword);
      }
      setEditStaffTarget(null);
      setEditStaffPassword('');
      setEditStaffResetDefault(false);
      showToast(
        temporaryPassword
          ? `${updated.name} reposto para a palavra-passe padrão (${temporaryPassword}). Atualizará no próximo login.`
          : `Dados de ${updated.name} atualizados com sucesso.`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao atualizar utilizador.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleStaffAccess = async (staff: DbStaffMember) => {
    const newStatus = staff.status === 'Ativo' ? 'Revogado' : 'Ativo';
    try {
      const { staff: updated } = await portalApi.updateStaffStatus(authToken, staff.id, newStatus);
      setStaffList((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      showToast(
        newStatus === 'Revogado'
          ? `Acesso de ${updated.name} revogado no Supabase.`
          : `Acesso de ${updated.name} reativado.`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao alterar estado do utilizador.');
    }
  };

  const handleCreateInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    const unitPriceNum = Number(invAmount);
    const qtyNum = Math.max(1, Number(invQuantity) || 1);
    const totalAmount = Math.round(unitPriceNum * qtyNum * (1 + invTaxRate / 100) * 100) / 100;
    if (!invStudentName.trim() || !invGuardianName.trim() || !Number.isFinite(unitPriceNum) || unitPriceNum <= 0) {
      return;
    }
    const cleanNif = invNif.trim() ? invNif.replace(/\s+/g, '') : '999999999';
    if (!/^(999999999|\d{9,10})$/.test(cleanNif)) {
      showToast('NIF inválido. Utilize 9 ou 10 dígitos ou 999999999 (Consumidor Final).');
      return;
    }

    setSubmitting(true);
    try {
      const effectivePrefix = invElectronicMode ? 'FE' : invDocPrefix;
      const effectiveStatus = invElectronicMode
        ? invFactPlusDocType === 'factura-recibo'
          ? 'Liquidado'
          : invInitialStatus
        : invDocPrefix === 'FR'
        ? 'Liquidado'
        : 'Pendente';

      const { record, factplusValidation } = await portalApi.createFinancialRecord(authToken, {
        studentId: invStudentId || undefined,
        studentName: invStudentName.trim(),
        guardianName: invGuardianName.trim(),
        nif: cleanNif,
        classGroup: invClassGroup.trim() || 'Creche Mayelin',
        description: invDescription.trim() || 'Mensalidade Escolar',
        amount: totalAmount,
        paymentMethod: invMethod,
        dueDate: invDueDate.trim() || defaultIsoDueDate,
        status: effectiveStatus,
        docPrefix: effectivePrefix,
        electronicMode: invElectronicMode,
        taxRate: invTaxRate,
        taxExemptionCode: invTaxRate === 0 ? invTaxExemptionCode : undefined,
        currency: invCurrency,
        clientAddress: invClientAddress.trim() || 'Luanda, Angola',
        clientCity: invClientCity.trim() || 'Luanda',
        clientEmail: invClientEmail.trim() || undefined,
        itemCode: invItemCode.trim() || 'PROP-EDU',
        quantity: qtyNum,
        unitPrice: unitPriceNum,
        retentionRate: invRetentionRate,
        factplusDocType: invElectronicMode ? invFactPlusDocType : undefined,
        observation: invObservation.trim() || undefined
      });
      setFinancialRecords((prev) => [record, ...prev]);
      setInvStudentId('');
      setInvStudentName('');
      setInvGuardianName('');
      setInvNif('');
      setInvDocPrefix('FT');
      setInvElectronicMode(false);
      setInvInitialStatus('Pendente');
      setInvFactPlusDocType('factura');
      setInvClientAddress('Luanda, Angola');
      setInvClientCity('Luanda');
      setInvClientEmail('');
      setInvItemCode('PROP-EDU');
      setInvQuantity('1');
      setInvCurrency('AOA');
      setInvTaxRate(0);
      setInvTaxExemptionCode('M10');
      setInvRetentionRate(0);
      setInvObservation('');
      setAddInvoiceModalOpen(false);
      if (factplusValidation) {
        setValidationResultModal(factplusValidation);
        if (factplusValidation.valid) {
          showToast(
            `Fatura Eletrónica ${record.invoice_number} certificada na FactPlus (${factplusValidation.reference || 'OK'})!`
          );
        } else {
          showToast(
            `Fatura Eletrónica ${record.invoice_number} emitida! ${factplusValidation.message}`
          );
        }
      } else {
        showToast(`Documento ${record.invoice_number} emitido e gravado com sucesso!`);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao emitir fatura.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleBatchCreateInvoices = async (e: React.FormEvent) => {
    e.preventDefault();
    const numericAmount = Number(batchAmount);
    if (!batchDescription.trim() || !Number.isFinite(numericAmount) || numericAmount <= 0) {
      showToast('Indique uma descrição e valor válidos para o lote.');
      return;
    }
    setSubmitting(true);
    try {
      const result = await portalApi.createBatchFinancialRecords(authToken, {
        classroomName: batchClassFilter,
        description: batchDescription.trim(),
        amount: numericAmount,
        paymentMethod: batchMethod,
        dueDate: batchDueDate.trim() || defaultIsoDueDate,
        docPrefix: batchDocPrefix,
        electronicMode: batchDocPrefix === 'FE'
      });
      if (result.records.length > 0) {
        setFinancialRecords((prev) => [...result.records, ...prev]);
      }
      setBatchInvoiceModalOpen(false);
      if (result.createdCount === 0) {
        showToast(`Nenhuma nova fatura emitida (${result.skippedCount} criança(s) já faturadas para "${batchDescription.trim()}").`);
      } else {
        showToast(
          `${result.createdCount} fatura(s) emitida(s) em lote${
            result.skippedCount > 0 ? ` • ${result.skippedCount} já existente(s) ignorada(s)` : ''
          }.`
        );
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao emitir faturação em lote.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleMarkInvoicePaid = async (record: DbFinancialRecord) => {
    try {
      const { record: updated } = await portalApi.updateFinancialStatus(authToken, record.id, 'Liquidado');
      setFinancialRecords((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
      showToast(`Fatura ${updated.invoice_number} marcada como Liquidada.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao atualizar fatura.');
    }
  };

  const handleSendInvoiceReminder = async (record: DbFinancialRecord) => {
    try {
      const { record: updated } = await portalApi.updateFinancialStatus(authToken, record.id, 'Aviso Enviado');
      setFinancialRecords((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
      showToast(`Aviso de cobrança registado para ${updated.invoice_number}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao registar aviso de pagamento.');
    }
  };

  const handleConfirmCancelInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelInvoiceTarget) return;
    setCancelingInvoice(true);
    try {
      const res = await portalApi.cancelInvoiceFactPlus(
        authToken,
        cancelInvoiceTarget.id,
        cancelInvoiceReason.trim() || undefined
      );
      setFinancialRecords((prev) =>
        prev.map((r) => (r.id === res.record.id ? res.record : r))
      );
      showToast(`Fatura ${res.record.invoice_number} marcada como cancelada.`);
      setCancelInvoiceTarget(null);
      setCancelInvoiceReason('');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao cancelar fatura.');
    } finally {
      setCancelingInvoice(false);
    }
  };

  const handleExportHistoryCsv = () => {
    const recordsOnly = filteredHistoryInvoices.map((item) => item.record);
    const csv = buildFinancialLedgerCsv(recordsOnly, []);
    const tag = new Date().toISOString().slice(0, 10);
    downloadCsvFile(`Historico_Faturas_Mayelin_${tag}.csv`, csv);
    showToast(`Histórico exportado (${recordsOnly.length} fatura(s)) em CSV!`);
  };

  const handleCreateExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    const numericAmount = Number(expAmount);
    if (!expDescription.trim() || !expSupplierName.trim() || !Number.isFinite(numericAmount) || numericAmount <= 0) {
      showToast('Preencha descrição, fornecedor/colaborador e valor superior a zero.');
      return;
    }
    setSubmitting(true);
    try {
      const { expense } = await portalApi.createExpense(authToken, {
        category: expCategory,
        description: expDescription.trim(),
        supplierName: expSupplierName.trim(),
        supplierNif: expSupplierNif.trim() || undefined,
        amount: numericAmount,
        paymentMethod: expMethod,
        expenseDate: expDate || todayIsoDate,
        status: expStatus,
        notes: expNotes.trim() || undefined
      });
      setExpensesList((prev) => [expense, ...prev]);
      setExpensesSchemaReady(true);
      setExpDescription('');
      setExpSupplierName('');
      setExpSupplierNif('');
      setExpAmount('');
      setExpNotes('');
      setAddExpenseModalOpen(false);
      showToast(`Despesa ${expense.reference_code} registada com sucesso!`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao registar despesa.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleExpenseStatus = async (expense: DbFinancialExpense, nextStatus: 'Pago' | 'Pendente') => {
    try {
      const { expense: updated } = await portalApi.updateExpenseStatus(authToken, expense.id, nextStatus);
      setExpensesList((prev) => prev.map((e) => (e.id === updated.id ? updated : e)));
      showToast(`Despesa ${updated.reference_code} atualizada para "${nextStatus}".`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao atualizar estado da despesa.');
    }
  };

  const handleDeleteExpense = async (expense: DbFinancialExpense) => {
    try {
      await portalApi.deleteExpense(authToken, expense.id);
      setExpensesList((prev) => prev.filter((e) => e.id !== expense.id));
      showToast(`Despesa ${expense.reference_code} removida.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao remover despesa.');
    }
  };

  const handleExportFinanceCsv = () => {
    const csv = buildFinancialLedgerCsv(financialRecords, expensesList);
    const monthTag = new Date().toISOString().slice(0, 7);
    downloadCsvFile(`Gestao_Financeira_Mayelin_${monthTag}.csv`, csv);
    showToast('Mapa financeiro (Receitas & Despesas) exportado em CSV!');
  };

  const handleValidateFactPlus = async (record: DbFinancialRecord) => {
    setValidatingInvoiceId(record.id);
    try {
      const result = await portalApi.validateInvoiceFactPlus(authToken, record.id);
      if (result.record) {
        setFinancialRecords((prev) =>
          prev.map((r) =>
            r.id === result.record.id
              ? {
                  ...result.record,
                  factplus_reference: result.reference ?? result.record.factplus_reference,
                  factplus_status: result.factplusStatus ?? result.record.factplus_status,
                  factplus_message: result.message ?? result.record.factplus_message
                }
              : r
          )
        );
      }
      setValidationResultModal(result);
      showToast(
        result.valid
          ? `Fatura ${record.invoice_number} validada na FactPlus!`
          : result.message
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao validar fatura na FactPlus.');
    } finally {
      setValidatingInvoiceId(null);
    }
  };

  const handleVerifyFactPlusReference = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!verifyRefInput.trim()) return;
    setVerifyingRef(true);
    setVerifyRefResult(null);
    try {
      const res = await portalApi.verifyFactPlusReference(authToken, {
        reference: verifyRefInput.trim(),
        docType: verifyRefDocType,
        financialRecordId: verifyRefRecordId || undefined
      });
      setVerifyRefResult(res);
      if (res.record) {
        setFinancialRecords((prev) => prev.map((r) => (r.id === res.record!.id ? res.record! : r)));
      }
      showToast(res.valid ? `Referência ${res.reference} validada!` : res.message);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao consultar referência na FactPlus.');
    } finally {
      setVerifyingRef(false);
    }
  };

  const getImportCandidateKey = (doc: FactPlusImportCandidate, index: number): string =>
    `${doc.invoiceNumber}::${doc.factplusReference || index}`;

  const applyImportCandidates = (docs: FactPlusImportCandidate[]) => {
    setImportCandidates(docs);
    const nextSelected = new Set<string>();
    const nextStudentMap: Record<string, string> = {};
    docs.forEach((doc, idx) => {
      const key = getImportCandidateKey(doc, idx);
      if (!doc.alreadyExists) {
        nextSelected.add(key);
      }
      if (doc.matchedStudentId) {
        nextStudentMap[key] = doc.matchedStudentId;
      }
    });
    setImportSelectedKeys(nextSelected);
    setImportStudentOverrides(nextStudentMap);
  };

  const openImportFactPlusModal = () => {
    setImportError(null);
    setImportWarnings([]);
    setImportCandidates([]);
    setImportSelectedKeys(new Set());
    setImportStudentOverrides({});
    setImportSearch('');
    setImportFileName(null);
    setImportSourceLabel(null);
    setImportTab(factPlusStatus?.configured ? 'online' : 'file');
    setImportFactPlusModalOpen(true);
  };

  const handleFetchFactPlusOnline = async () => {
    setImportLoading(true);
    setImportError(null);
    setImportWarnings([]);
    try {
      const res = await portalApi.fetchFactPlusDocuments(authToken, importDocTypes);
      setImportWarnings(res.warnings || []);
      if (!res.configured) {
        setImportCandidates([]);
        setImportSelectedKeys(new Set());
        return;
      }
      setImportSourceLabel('Sincronização Direta FactPlus');
      applyImportCandidates(res.documents);
      if (res.documents.length === 0 && res.warnings.length === 0) {
        setImportWarnings(['Nenhum documento devolvido pela conta FactPlus para os tipos selecionados.']);
      }
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Erro ao sincronizar faturas da FactPlus.');
    } finally {
      setImportLoading(false);
    }
  };

  const handleFactPlusFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    setImportError(null);
    setImportWarnings([]);
    if (!file) return;

    if (file.size > 5 * 1024 * 1024) {
      setImportError('O ficheiro selecionado excede o limite de 5 MB.');
      e.target.value = '';
      return;
    }

    const reader = new FileReader();
    reader.onload = async () => {
      const content = typeof reader.result === 'string' ? reader.result : '';
      if (!content.trim()) {
        setImportError('O ficheiro selecionado está vazio ou ilegível.');
        return;
      }
      setImportLoading(true);
      setImportFileName(file.name);
      try {
        const res = await portalApi.parseFactPlusImportFile(authToken, {
          filename: file.name,
          content
        });
        setImportSourceLabel(
          res.source === 'saft-ao'
            ? `SAF-T (AO) XML — ${file.name}`
            : `Ficheiro CSV FactPlus — ${file.name}`
        );
        applyImportCandidates(res.documents);
      } catch (err) {
        setImportCandidates([]);
        setImportSelectedKeys(new Set());
        setImportError(
          err instanceof Error ? err.message : 'Não foi possível ler os documentos do ficheiro FactPlus.'
        );
      } finally {
        setImportLoading(false);
        e.target.value = '';
      }
    };
    reader.readAsText(file);
  };

  const handleCommitFactPlusImport = async () => {
    const selectedPayload = importCandidates
      .map((doc, idx) => ({ doc, key: getImportCandidateKey(doc, idx) }))
      .filter(({ doc, key }) => !doc.alreadyExists && importSelectedKeys.has(key))
      .map(({ doc, key }) => {
        const studentId = importStudentOverrides[key] || doc.matchedStudentId || null;
        const matchedStudent = studentId ? studentsList.find((s) => s.id === studentId) : null;
        return {
          ...doc,
          studentId,
          studentName: matchedStudent?.name || doc.studentName,
          classGroup: matchedStudent?.classroom_name || 'Importado FactPlus'
        };
      });

    if (selectedPayload.length === 0) {
      showToast('Selecione pelo menos uma fatura nova para importar.');
      return;
    }

    setImportCommitting(true);
    setImportError(null);
    try {
      const res = await portalApi.importFactPlusDocuments(authToken, {
        documents: selectedPayload,
        notifyParents: importNotifyParents
      });
      if (res.records.length > 0) {
        setFinancialRecords((prev) => [...res.records, ...prev]);
      }
      setImportFactPlusModalOpen(false);
      showToast(
        `${res.importedCount} fatura(s) importada(s) do sistema FactPlus${
          res.skippedCount > 0 ? ` • ${res.skippedCount} duplicada(s) ignorada(s)` : ''
        }!`
      );
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Erro ao concluir a importação.');
    } finally {
      setImportCommitting(false);
    }
  };

  const handleSendReceiptByFactPlus = async () => {
    if (!receiptModalRecord) return;
    setSendingReceiptEmail(true);
    try {
      const res = await portalApi.sendInvoiceFactPlusEmail(authToken, receiptModalRecord.id, {
        email: receiptSendEmail.trim() || undefined
      });
      showToast(res.message);
      setReceiptSendEmail('');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Não foi possível enviar o documento pela FactPlus.');
    } finally {
      setSendingReceiptEmail(false);
    }
  };

  const handleAnnouncementFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    setAnnAttachmentError(null);
    if (!file) return;

    const allowedTypes = new Set([
      'application/pdf',
      'text/plain',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'image/png',
      'image/jpeg',
      'image/webp'
    ]);
    const lowerName = file.name.toLowerCase();
    const resolvedType =
      file.type ||
      (lowerName.endsWith('.pdf')
        ? 'application/pdf'
        : lowerName.endsWith('.txt')
        ? 'text/plain'
        : lowerName.endsWith('.doc')
        ? 'application/msword'
        : lowerName.endsWith('.docx')
        ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
        : '');

    if (!allowedTypes.has(resolvedType)) {
      setAnnAttachmentError('Formato não suportado. Utilize PDF, Word (.doc/.docx), TXT ou imagem (PNG/JPG).');
      e.target.value = '';
      return;
    }

    if (file.size > 3 * 1024 * 1024) {
      setAnnAttachmentError('O documento excede o limite máximo de 3 MB.');
      e.target.value = '';
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      if (!result.startsWith('data:')) {
        setAnnAttachmentError('Não foi possível ler o ficheiro selecionado.');
        return;
      }
      setAnnAttachment({
        name: file.name,
        type: resolvedType,
        size: file.size,
        dataUrl: result
      });

      if (!annTitle.trim()) {
        const cleanTitle = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
        if (cleanTitle) setAnnTitle(cleanTitle);
      }

      if (resolvedType === 'text/plain' && !annContent.trim()) {
        const textReader = new FileReader();
        textReader.onload = () => {
          if (typeof textReader.result === 'string' && textReader.result.trim()) {
            setAnnContent(textReader.result.trim().slice(0, 4000));
          }
        };
        textReader.readAsText(file, 'UTF-8');
      }
    };
    reader.readAsDataURL(file);
  };

  const handleDownloadAnnouncementAttachment = async (ann: DbAnnouncement) => {
    setDownloadingAnnId(ann.id);
    try {
      await portalApi.downloadAnnouncementAttachment(authToken, ann.id, ann.attachment_name);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao descarregar documento anexo.');
    } finally {
      setDownloadingAnnId(null);
    }
  };

  const handleCreateAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!annTitle.trim() || (!annContent.trim() && !annAttachment)) return;
    setSubmitting(true);
    try {
      const { announcement, schemaColumnWarning } = await portalApi.createAnnouncement(authToken, {
        title: annTitle.trim(),
        content: annContent.trim(),
        channels: annChannels.length > 0 ? annChannels : ['App Push'],
        target: annTarget,
        priority: annPriority,
        authorizationsRequired: annAuthReq,
        attachment: annAttachment
      });
      setAnnouncementsList((prev) => [announcement, ...prev]);
      setAnnTitle('');
      setAnnContent('');
      setAnnAuthReq(false);
      setAnnAttachment(null);
      setAnnAttachmentError(null);
      setCommsModalOpen(false);
      showToast(
        schemaColumnWarning
          ? 'Circular publicada, mas execute a migração SQL do Supabase para guardar anexos.'
          : 'Circular publicada no Supabase para toda a comunidade!'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao publicar circular.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAppointmentStatusChange = async (
    id: string,
    status: 'Agendada' | 'Confirmada' | 'Realizada' | 'Cancelada'
  ) => {
    try {
      const { appointment } = await portalApi.updateAppointmentStatus(authToken, id, status);
      setAppointmentsList((prev) => prev.map((a) => (a.id === appointment.id ? appointment : a)));
      showToast(`Visita atualizada para "${status}".`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao atualizar visita.');
    }
  };

  const handleAuthorizationStatusChange = async (id: string, status: 'Aprovado' | 'Pendente') => {
    try {
      const { authorization } = await portalApi.updateAuthorizationStatus(authToken, id, status);
      setPickupAuthorizations((prev) => prev.map((p) => (p.id === authorization.id ? authorization : p)));
      showToast(`Autorização de retirada marcada como "${status}".`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao atualizar autorização.');
    }
  };

  const toggleChannel = (ch: string) => {
    setAnnChannels((prev) => (prev.includes(ch) ? prev.filter((c) => c !== ch) : [...prev, ch]));
  };

  const userInitials = currentUser.name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join('');

  const adminSectionMeta: Record<AdminSection, { label: string; subtitle: string }> = {
    overview: {
      label: 'Visão Geral',
      subtitle: 'Resumo institucional, ocupação das turmas e situação financeira'
    },
    classes: {
      label: 'Turmas & Crianças',
      subtitle: 'Gestão de salas, vagas, rácios e matrículas'
    },
    finance: {
      label: 'Gestão Financeira',
      subtitle: 'Propinas em Kwanza (Kz), liquidações e recibos AGT'
    },
    hr: {
      label: 'Equipa & Utilizadores',
      subtitle: 'Educadoras (Tias), encarregados e controlo de acesso'
    },
    comms: {
      label: 'Circulares, Visitas & Portaria',
      subtitle: 'Comunicação escolar, agendamentos e autorizações'
    },
    settings: {
      label: 'Configurações & RGPD',
      subtitle: 'Políticas de privacidade e conformidade institucional'
    }
  };

  const adminToolbarControls = (
    <>
      <div className="flex items-center gap-2 text-xs min-w-0">
        <span className="font-bold text-[#ed145b] whitespace-nowrap">Direcção Geral</span>
        <span className="text-[#c9b4a8]" aria-hidden="true">/</span>
        <span className="font-extrabold text-[#211a14] whitespace-nowrap truncate">
          {adminSectionMeta[activeSection].label}
        </span>
      </div>

      <div className="flex items-center gap-2 flex-1 md:justify-end">
        <div className="flex-1 max-w-md">
          <label htmlFor="admin-global-search" className="sr-only">
            Pesquisar crianças, turmas, NIF ou colaboradores
          </label>
          <div className="relative">
            <Search className="w-4 h-4 text-[#8c6b6d] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              id="admin-global-search"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Pesquisar criança, turma, NIF ou colaborador..."
              className="w-full pl-9 pr-8 py-1.5 text-xs rounded-xl bg-[#fff8f5] border border-[#eee0d6] focus:bg-white focus:border-[#ed145b] focus:ring-2 focus:ring-pink-100 focus:outline-none transition-all placeholder:text-[#8c6b6d]"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#8c6b6d] hover:text-[#5c3f42] text-xs cursor-pointer"
                aria-label="Limpar pesquisa"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={loadOverview}
          disabled={loading}
          className="px-2.5 py-1.5 rounded-xl bg-[#faebe1] hover:bg-[#eee0d6] text-[#5c3f42] text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
          title="Atualizar dados do Supabase"
          aria-label="Atualizar dados"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-[#ed145b]' : ''}`} />
          <span className="hidden sm:inline">Atualizar</span>
        </button>

        <div className="relative">
          <button
            type="button"
            onClick={() => setNotificationOpen(!notificationOpen)}
            className="relative p-2 rounded-xl text-[#5c3f42] hover:bg-[#faebe1] focus:outline-none transition-colors cursor-pointer"
            aria-label="Alertas pendentes"
          >
            <Bell className="w-4 h-4" />
            {(metrics.pendingAppointments > 0 || metrics.pendingPickups > 0 || metrics.pendingCount > 0) && (
              <span className="absolute top-1 right-1 w-2.5 h-2.5 bg-[#ed145b] rounded-full ring-2 ring-white" />
            )}
          </button>

          {notificationOpen && (
            <div
              className="absolute right-0 mt-2 w-80 bg-white rounded-2xl shadow-xl border border-[#eee0d6] p-3 z-50 text-xs"
              role="dialog"
              aria-label="Notificações"
            >
              <div className="flex items-center justify-between pb-2 border-b border-[#eee0d6] mb-2">
                <span className="font-bold text-[#211a14]">Resumo Operacional</span>
                <button
                  type="button"
                  onClick={() => setNotificationOpen(false)}
                  className="text-[#8c6b6d] hover:text-[#211a14] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="space-y-2">
                <div className="p-2 rounded-xl bg-amber-50 border border-amber-100 text-amber-900">
                  <p className="font-bold">{metrics.pendingCount} Faturas por Liquidar</p>
                </div>
                <div className="p-2 rounded-xl bg-pink-50 border border-pink-100 text-pink-900">
                  <p className="font-bold">{metrics.pendingAppointments} Visitas Agendadas pelo Website</p>
                </div>
                <div className="p-2 rounded-xl bg-sky-50 border border-sky-100 text-sky-900">
                  <p className="font-bold">{metrics.pendingPickups} Autorizações de Portaria Pendentes</p>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );

  return (
    <div
      role="region"
      aria-label="Painel da Direcção Geral e Gestão Executiva"
      className="bg-[#fff8f5] text-[#211a14] w-full flex-1 flex flex-col overflow-hidden font-['Nunito_Sans'] antialiased min-h-0"
    >
      {headerPortalTarget && createPortal(adminToolbarControls, headerPortalTarget)}

      {headerPortalTarget === undefined && (
        <header
          className="bg-white border-b border-[#eee0d6] px-4 sm:px-6 py-3 flex flex-col md:flex-row md:items-center justify-between gap-3 shrink-0 z-20"
          role="banner"
        >
          {adminToolbarControls}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-xl text-[#5c3f42] hover:text-[#211a14] hover:bg-[#faebe1] transition-colors flex items-center gap-1.5 text-xs font-bold"
            >
              <ArrowLeft className="w-4 h-4 text-pink-600" />
              <span className="hidden sm:inline">Voltar ao Website</span>
            </button>
          )}
        </header>
      )}

      {/* 2. BODY LAYOUT */}
      <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">
        <nav
          className="w-full md:w-64 lg:w-[260px] bg-white text-[#5c3f42] p-3 sm:p-4 flex md:flex-col justify-between shrink-0 overflow-x-auto md:overflow-y-auto border-b md:border-b-0 md:border-r border-[#eee0d6]"
          aria-label="Menu principal de gestão"
        >
          <div className="flex md:flex-col gap-1 w-full">
            <span className="text-[11px] font-bold text-[#8c6b6d] px-3 py-1.5 hidden md:block">
              Módulos de Gestão
            </span>

            {[
              { id: 'overview', label: 'Visão Geral', icon: Activity, count: null },
              { id: 'classes', label: 'Turmas & Crianças', icon: GraduationCap, count: metrics.totalStudents },
              { id: 'finance', label: 'Gestão Financeira', icon: DollarSign, count: metrics.pendingCount > 0 ? metrics.pendingCount : null },
              { id: 'hr', label: 'Equipa & Utilizadores', icon: Users, count: metrics.totalStaffCount },
              {
                id: 'comms',
                label: 'Circulares & Portaria',
                icon: Send,
                count: metrics.pendingAppointments + metrics.pendingPickups > 0 ? metrics.pendingAppointments + metrics.pendingPickups : null
              },
              { id: 'settings', label: 'Configurações & RGPD', icon: Settings, count: null }
            ].map((item) => {
              const Icon = item.icon;
              const isActive = activeSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveSection(item.id as AdminSection)}
                  className={`min-h-[40px] md:w-full px-3 py-2 rounded-lg text-xs font-bold flex items-center justify-between gap-2.5 transition-colors text-left whitespace-nowrap shrink-0 cursor-pointer ${
                    isActive
                      ? 'bg-[#ed145b] text-white'
                      : 'text-[#5c3f42] hover:bg-[#fff1e7] hover:text-[#211a14]'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.count !== null && (
                    <span
                      className={`text-[11px] font-bold tabular-nums shrink-0 ${
                        isActive ? 'text-white/90' : 'text-[#8c6b6d]'
                      }`}
                    >
                      {item.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="pt-4 mt-4 border-t border-[#eee0d6] hidden md:block space-y-2 px-2">
            <div className="flex items-center justify-between text-xs">
              <span className="text-[#8c6b6d]">Ocupação</span>
              <span className="font-bold tabular-nums text-[#211a14]">{metrics.occupancyPct}%</span>
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="text-[#8c6b6d]">Liquidado</span>
              <span className="font-bold tabular-nums text-emerald-700">{metrics.paidPct}%</span>
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="text-[#8c6b6d]">Pendências</span>
              <span className="font-bold tabular-nums text-[#ed145b]">
                {metrics.pendingAppointments + metrics.pendingPickups + metrics.pendingCount}
              </span>
            </div>
          </div>
        </nav>

        <main className="flex-1 min-h-0 p-4 sm:p-6 lg:p-8 overflow-y-auto bg-[#fff8f5] focus:outline-none" tabIndex={-1}>
          <div className="max-w-7xl mx-auto w-full space-y-6">
          {toastMessage && (
            <div
              role="status"
              aria-live="polite"
              className="p-3.5 bg-[#211a14] text-white text-xs font-bold rounded-xl flex items-center gap-2 border border-[#5c3f42]"
            >
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>{toastMessage}</span>
            </div>
          )}

          {loadError && (
            <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
                <span className="font-semibold">{loadError}</span>
              </div>
              <button
                type="button"
                onClick={loadOverview}
                className="px-3 py-1.5 rounded-lg bg-rose-600 text-white font-bold hover:bg-rose-700 cursor-pointer shrink-0"
              >
                Recarregar
              </button>
            </div>
          )}

          {loading ? (
            <div className="py-16 flex flex-col items-center justify-center gap-3">
              <div className="w-8 h-8 border-3 border-pink-200 border-t-[#ed145b] rounded-full animate-spin" />
              <p className="text-xs font-bold text-[#5c3f42]">A carregar dados reais do Supabase...</p>
            </div>
          ) : (
            <>
              {/* SECÇÃO 1: VISÃO GERAL */}
              {activeSection === 'overview' && (
                <div className="space-y-6 animate-in fade-in duration-150">
                  {/* Cabeçalho de Secção com Ações Principais */}
                  <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-4 border-b border-[#eee0d6]">
                    <div>
                      <h1 className="text-xl sm:text-2xl font-extrabold font-['Quicksand'] text-[#211a14] tracking-tight">
                        {adminSectionMeta.overview.label}
                      </h1>
                      <p className="text-xs sm:text-sm text-[#5c3f42] mt-0.5">
                        {classesList.length} turmas · {metrics.totalStudents} crianças · {metrics.activeStaffCount} membros de equipa
                      </p>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap shrink-0">
                      <button
                        type="button"
                        onClick={() => setAddClassModalOpen(true)}
                        className="min-h-[40px] px-4 py-2 rounded-lg bg-white border border-[#eee0d6] hover:bg-[#faebe1] text-[#211a14] font-bold text-xs flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5 text-[#ed145b]" />
                        <span>Criar Turma</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setBatchStudentInitialClassId('');
                          setBatchStudentModalOpen(true);
                        }}
                        className="min-h-[40px] px-4 py-2 rounded-lg bg-[#fd9924] hover:bg-amber-600 text-white font-bold text-xs flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
                      >
                        <Users className="w-3.5 h-3.5" />
                        <span>Matricular por Turma</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setAddStudentModalOpen(true)}
                        className="min-h-[40px] px-4 py-2 rounded-lg bg-[#ed145b] hover:bg-pink-600 text-white font-bold text-xs flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
                      >
                        <Baby className="w-3.5 h-3.5" />
                        <span>Matricular Criança</span>
                      </button>
                    </div>
                  </div>

                  {/* Faixa de Métricas Principais (4 Colunas) */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                    <div className="bg-white p-4 sm:p-5 rounded-xl border border-[#eee0d6]">
                      <div className="flex items-center justify-between text-xs font-bold text-[#5c3f42]">
                        <span>Crianças Matriculadas</span>
                        <Baby className="w-4 h-4 text-[#ed145b]" />
                      </div>
                      <p className="text-2xl sm:text-3xl font-extrabold font-['Quicksand'] tabular-nums text-[#211a14] mt-2">
                        {metrics.totalStudents}
                      </p>
                      <p className="text-xs text-[#5c3f42] mt-1.5 tabular-nums">
                        {metrics.occupancyPct}% de ocupação · {metrics.totalCapacity} vagas
                      </p>
                    </div>

                    <div className="bg-white p-4 sm:p-5 rounded-xl border border-[#eee0d6]">
                      <div className="flex items-center justify-between text-xs font-bold text-[#5c3f42]">
                        <span>Equipa & Educadoras</span>
                        <Users className="w-4 h-4 text-[#00a6c0]" />
                      </div>
                      <p className="text-2xl sm:text-3xl font-extrabold font-['Quicksand'] tabular-nums text-[#211a14] mt-2">
                        {metrics.activeStaffCount}
                      </p>
                      <p className="text-xs text-[#5c3f42] mt-1.5 tabular-nums">
                        {metrics.totalStaffCount} contas ativas no portal
                      </p>
                    </div>

                    <div className="bg-white p-4 sm:p-5 rounded-xl border border-[#eee0d6]">
                      <div className="flex items-center justify-between text-xs font-bold text-[#5c3f42]">
                        <span>Tesouraria & Receitas</span>
                        <DollarSign className="w-4 h-4 text-emerald-700" />
                      </div>
                      <p className="text-2xl font-extrabold font-['Quicksand'] tabular-nums text-[#211a14] mt-2 truncate">
                        Kz {metrics.totalPaid.toLocaleString('pt-PT')}
                      </p>
                      <p className="text-xs text-emerald-700 font-semibold mt-1.5 tabular-nums">
                        {metrics.paidPct}% cobrado · Saldo: Kz {metrics.netCashBalance.toLocaleString('pt-PT')}
                      </p>
                    </div>

                    <div className="bg-white p-4 sm:p-5 rounded-xl border border-[#eee0d6]">
                      <div className="flex items-center justify-between text-xs font-bold text-[#5c3f42]">
                        <span>Visitas & Portaria</span>
                        <DoorOpen className="w-4 h-4 text-[#fd9924]" />
                      </div>
                      <p className="text-2xl sm:text-3xl font-extrabold font-['Quicksand'] tabular-nums text-[#211a14] mt-2">
                        {appointmentsList.length}
                      </p>
                      <p className="text-xs text-[#5c3f42] mt-1.5 tabular-nums">
                        {metrics.pendingAppointments} visitas agendadas · {metrics.pendingPickups} autorizações
                      </p>
                    </div>
                  </div>

                  {/* Grelha Principal Assimétrica (8 + 4 Colunas) */}
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                    {/* Coluna Esquerda: Turmas & Visitas */}
                    <div className="lg:col-span-8 space-y-6">
                      {/* Tabela Resumo das Turmas */}
                      <section className="bg-white rounded-xl border border-[#eee0d6] overflow-hidden">
                        <div className="px-5 py-4 border-b border-[#eee0d6] flex items-center justify-between gap-3">
                          <div>
                            <h2 className="text-sm font-bold font-['Quicksand'] text-[#211a14]">
                              Lotação das Turmas & Educadoras Titulares
                            </h2>
                            <p className="text-xs text-[#8c6b6d]">
                              Distribuição atual por sala e ciclo infantil
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => setActiveSection('classes')}
                            className="text-xs font-bold text-[#ed145b] hover:underline whitespace-nowrap cursor-pointer"
                          >
                            Gerir Turmas
                          </button>
                        </div>

                        {classesList.length === 0 ? (
                          <div className="p-8 text-center space-y-3 text-xs text-[#5c3f42]">
                            <p className="font-bold text-sm text-[#211a14]">Ainda não existem turmas registadas.</p>
                            <button
                              type="button"
                              onClick={() => setAddClassModalOpen(true)}
                              className="px-4 py-2 rounded-lg bg-[#ed145b] text-white font-bold hover:bg-pink-600 transition-colors cursor-pointer"
                            >
                              Criar Primeira Turma
                            </button>
                          </div>
                        ) : (
                          <div className="overflow-x-auto">
                            <table className="w-full text-left text-xs">
                              <thead className="bg-[#fffcf9] border-b border-[#eee0d6] text-[#5c3f42] font-bold text-[11px]">
                                <tr>
                                  <th className="px-5 py-3">Turma</th>
                                  <th className="px-5 py-3">Educadora (Tia)</th>
                                  <th className="px-5 py-3">Ocupação</th>
                                  <th className="px-5 py-3 text-right">Matrículas</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-[#eee0d6]">
                                {classesList.slice(0, 5).map((cls) => {
                                  const pct = cls.capacity > 0 ? Math.min(100, Math.round((cls.enrolled / cls.capacity) * 100)) : 0;
                                  return (
                                    <tr key={cls.id} className="hover:bg-[#fff8f5] transition-colors">
                                      <td className="px-5 py-3">
                                        <p className="font-bold text-[#211a14]">{cls.name}</p>
                                        <span className="text-[11px] text-[#8c6b6d]">{cls.cycle}</span>
                                      </td>
                                      <td className="px-5 py-3 font-semibold text-[#00a6c0]">
                                        {formatEducatorName(cls.lead_teacher)}
                                      </td>
                                      <td className="px-5 py-3 w-36">
                                        <div className="flex items-center gap-2">
                                          <div className="flex-1 bg-[#faebe1] h-1.5 rounded-full overflow-hidden">
                                            <div
                                              className={`h-full rounded-full ${pct >= 90 ? 'bg-[#ed145b]' : 'bg-[#00a6c0]'}`}
                                              style={{ width: `${pct}%` }}
                                            />
                                          </div>
                                          <span className="text-[11px] font-bold tabular-nums text-[#5c3f42]">
                                            {pct}%
                                          </span>
                                        </div>
                                      </td>
                                      <td className="px-5 py-3 text-right font-bold tabular-nums text-[#211a14]">
                                        {cls.enrolled} / {cls.capacity}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </section>

                      {/* Visitas Agendadas Recentemente (Lista com divisores finos, sem cartões aninhados) */}
                      <section className="bg-white rounded-xl border border-[#eee0d6] overflow-hidden">
                        <div className="px-5 py-4 border-b border-[#eee0d6] flex items-center justify-between gap-3">
                          <div>
                            <h2 className="text-sm font-bold font-['Quicksand'] text-[#211a14]">
                              Visitas Agendadas pelo Website
                            </h2>
                            <p className="text-xs text-[#8c6b6d]">
                              Famílias interessadas em conhecer a creche
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => setActiveSection('comms')}
                            className="text-xs font-bold text-[#ed145b] hover:underline whitespace-nowrap cursor-pointer"
                          >
                            Gerir Todas
                          </button>
                        </div>

                        {appointmentsList.length === 0 ? (
                          <div className="p-6 text-center text-xs text-[#8c6b6d]">
                            Nenhuma visita agendada até ao momento.
                          </div>
                        ) : (
                          <div className="divide-y divide-[#eee0d6]">
                            {appointmentsList.slice(0, 4).map((apt) => (
                              <div
                                key={apt.id}
                                className="px-5 py-3.5 flex items-center justify-between gap-4 hover:bg-[#fff8f5] transition-colors text-xs"
                              >
                                <div className="min-w-0">
                                  <p className="font-bold text-[#211a14] truncate">
                                    {apt.parent_name} · Criança: {apt.child_name}
                                  </p>
                                  <p className="text-[11px] text-[#5c3f42] tabular-nums mt-0.5">
                                    {apt.visit_date} às {apt.visit_time} · {apt.whatsapp}
                                  </p>
                                </div>
                                <span
                                  className={`text-[11px] font-bold whitespace-nowrap shrink-0 ${
                                    apt.status === 'Confirmada'
                                      ? 'text-emerald-700'
                                      : apt.status === 'Cancelada'
                                      ? 'text-rose-700'
                                      : 'text-[#ed145b]'
                                  }`}
                                >
                                  {apt.status}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </section>
                    </div>

                    {/* Coluna Direita: Resumo Financeiro & Ações Rápidas */}
                    <div className="lg:col-span-4 space-y-6">
                      <section className="bg-white p-5 rounded-xl border border-[#eee0d6] space-y-4">
                        <div className="flex items-center justify-between">
                          <h2 className="text-sm font-bold font-['Quicksand'] text-[#211a14]">
                            Faturação (Kz)
                          </h2>
                          <button
                            type="button"
                            onClick={() => setActiveSection('finance')}
                            className="text-xs font-bold text-[#ed145b] hover:underline cursor-pointer"
                          >
                            Ver Faturas
                          </button>
                        </div>

                        <div className="space-y-3 text-xs">
                          <div className="space-y-1.5">
                            <div className="flex justify-between font-semibold">
                              <span className="text-[#5c3f42]">Liquidado</span>
                              <span className="font-bold tabular-nums text-emerald-700">
                                Kz {metrics.totalPaid.toLocaleString('pt-PT')} ({metrics.paidPct}%)
                              </span>
                            </div>
                            <div className="w-full bg-[#faebe1] h-2 rounded-full overflow-hidden">
                              <div className="bg-emerald-600 h-full rounded-full" style={{ width: `${metrics.paidPct}%` }} />
                            </div>
                          </div>

                          <div className="space-y-1.5">
                            <div className="flex justify-between font-semibold">
                              <span className="text-[#5c3f42]">Em Aberto</span>
                              <span className="font-bold tabular-nums text-amber-700">
                                Kz {metrics.totalPending.toLocaleString('pt-PT')} ({metrics.totalBilled > 0 ? 100 - metrics.paidPct : 0}%)
                              </span>
                            </div>
                            <div className="w-full bg-[#faebe1] h-2 rounded-full overflow-hidden">
                              <div
                                className="bg-amber-500 h-full rounded-full"
                                style={{ width: `${metrics.totalBilled > 0 ? 100 - metrics.paidPct : 0}%` }}
                              />
                            </div>
                          </div>
                        </div>

                        <div className="pt-3 border-t border-[#eee0d6]">
                          <button
                            type="button"
                            onClick={() => setAddInvoiceModalOpen(true)}
                            className="w-full min-h-[38px] px-3.5 py-2 rounded-lg bg-[#faebe1] hover:bg-[#f4e6db] text-[#211a14] font-bold text-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5 text-[#ed145b]" />
                            <span>Emitir Nova Fatura (Kz)</span>
                          </button>
                        </div>
                      </section>

                      <section className="bg-white rounded-xl border border-[#eee0d6] overflow-hidden">
                        <div className="px-5 py-3.5 border-b border-[#eee0d6]">
                          <h2 className="text-sm font-bold font-['Quicksand'] text-[#211a14]">
                            Ações Rápidas
                          </h2>
                        </div>
                        <div className="divide-y divide-[#eee0d6]">
                          <button
                            type="button"
                            onClick={() => setAddStaffModalOpen(true)}
                            className="w-full px-5 py-3 text-left text-xs font-bold text-[#211a14] hover:bg-[#fff8f5] flex items-center justify-between transition-colors cursor-pointer"
                          >
                            <span className="flex items-center gap-2.5">
                              <Users className="w-4 h-4 text-[#00a6c0]" />
                              <span>Cadastrar Tia / Encarregado</span>
                            </span>
                            <ArrowUpRight className="w-3.5 h-3.5 text-[#8c6b6d]" />
                          </button>

                          <button
                            type="button"
                            onClick={() => setCommsModalOpen(true)}
                            className="w-full px-5 py-3 text-left text-xs font-bold text-[#211a14] hover:bg-[#fff8f5] flex items-center justify-between transition-colors cursor-pointer"
                          >
                            <span className="flex items-center gap-2.5">
                              <Send className="w-4 h-4 text-[#ed145b]" />
                              <span>Publicar Circular Escolar</span>
                            </span>
                            <ArrowUpRight className="w-3.5 h-3.5 text-[#8c6b6d]" />
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              setActiveSection('finance');
                              setFinanceSubTab('historico');
                            }}
                            className="w-full px-5 py-3 text-left text-xs font-bold text-[#211a14] hover:bg-[#fff8f5] flex items-center justify-between transition-colors cursor-pointer"
                          >
                            <span className="flex items-center gap-2.5">
                              <History className="w-4 h-4 text-[#00a6c0]" />
                              <span>Histórico de Faturas ({financialRecords.length})</span>
                            </span>
                            <ArrowUpRight className="w-3.5 h-3.5 text-[#8c6b6d]" />
                          </button>

                          <button
                            type="button"
                            onClick={() => setSaftModalOpen(true)}
                            className="w-full px-5 py-3 text-left text-xs font-bold text-[#211a14] hover:bg-[#fff8f5] flex items-center justify-between transition-colors cursor-pointer"
                          >
                            <span className="flex items-center gap-2.5">
                              <FileSpreadsheet className="w-4 h-4 text-emerald-700" />
                              <span>Exportar Ficheiro SAF-T (AO)</span>
                            </span>
                            <ArrowUpRight className="w-3.5 h-3.5 text-[#8c6b6d]" />
                          </button>
                        </div>
                      </section>
                    </div>
                  </div>
                </div>
              )}

              {/* SECÇÃO 2: TURMAS & CRIANÇAS MATRICULADAS */}
              {activeSection === 'classes' && (
                <div className="space-y-6 animate-in fade-in duration-150">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <h3 className="text-base font-bold font-['Quicksand'] text-[#211a14]">
                        Gestão de Turmas & Matrículas
                      </h3>
                      <p className="text-xs text-[#5c3f42]">
                        Ciclos da Creche e Jardim de Infância • Registo real em Supabase
                      </p>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={openExcelImportModal}
                        className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-white border border-[#eee0d6] text-[#211a14] font-bold text-xs shadow-xs hover:bg-[#faebe1] transition-colors flex items-center gap-1.5 cursor-pointer"
                      >
                        <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
                        <span>Importar Excel</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setBatchStudentInitialClassId('');
                          setBatchStudentModalOpen(true);
                        }}
                        className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-[#00a6c0] text-white font-bold text-xs shadow-sm hover:bg-sky-700 transition-colors flex items-center gap-1.5 cursor-pointer"
                      >
                        <Users className="w-4 h-4" />
                        <span>Matricular em Massa por Turma</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setAddStudentModalOpen(true)}
                        className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-[#fd9924] text-white font-bold text-xs shadow-sm hover:bg-amber-600 transition-colors flex items-center gap-1.5 cursor-pointer"
                      >
                        <Baby className="w-4 h-4" />
                        <span>Matricular Criança</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setAddClassModalOpen(true)}
                        className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-[#ed145b] text-white font-bold text-xs shadow-sm hover:bg-pink-600 transition-colors flex items-center gap-1.5 cursor-pointer"
                      >
                        <Plus className="w-4 h-4" />
                        <span>Adicionar Nova Turma</span>
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 bg-white p-3 rounded-2xl border border-[#eee0d6]">
                    <div className="flex items-center gap-1.5 flex-wrap text-xs">
                      {(
                        [
                          { id: 'todos', label: 'Todos os Tipos' },
                          { id: 'bercario', label: 'Berçário' },
                          { id: 'maternal', label: 'Maternal' },
                          { id: 'jardim', label: 'Pré-Escolar & Jardim' }
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setClassTypeFilter(opt.id)}
                          className={`px-3 py-1.5 rounded-xl font-bold transition-colors cursor-pointer ${
                            classTypeFilter === opt.id
                              ? 'bg-[#ed145b] text-white'
                              : 'bg-[#fff8f5] text-[#5c3f42] hover:bg-[#faebe1]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>

                    <div className="flex items-center gap-2 text-xs">
                      <span className="text-[#8c6b6d] font-bold">Ordenação:</span>
                      <button
                        type="button"
                        onClick={() => setClassSortMode('type_alpha')}
                        className={`px-2.5 py-1 rounded-lg font-bold cursor-pointer transition-colors ${
                          classSortMode === 'type_alpha'
                            ? 'bg-pink-100 text-[#ed145b]'
                            : 'bg-[#fff8f5] text-[#5c3f42] hover:bg-[#faebe1]'
                        }`}
                      >
                        Tipo + A–Z
                      </button>
                      <button
                        type="button"
                        onClick={() => setClassSortMode('alpha')}
                        className={`px-2.5 py-1 rounded-lg font-bold cursor-pointer transition-colors ${
                          classSortMode === 'alpha'
                            ? 'bg-pink-100 text-[#ed145b]'
                            : 'bg-[#fff8f5] text-[#5c3f42] hover:bg-[#faebe1]'
                        }`}
                      >
                        Alfabética (A–Z)
                      </button>
                    </div>
                  </div>

                  {/* Classes Table */}
                  <div className="bg-white rounded-2xl border border-[#eee0d6] overflow-hidden shadow-xs">
                    {filteredClasses.length === 0 ? (
                      <div className="p-8 text-center space-y-2 text-xs text-[#5c3f42]">
                        <p className="font-bold text-sm text-[#211a14]">
                          {classesList.length === 0
                            ? 'Nenhuma turma registada ainda.'
                            : 'Nenhuma turma corresponde aos filtros atuais.'}
                        </p>
                        {classesList.length === 0 && (
                          <p>Crie a primeira turma da creche (ex: Berçário Ninho de Afeto, Maternal I, Jardim) para matricular crianças.</p>
                        )}
                      </div>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-[#fff8f5] border-b border-[#eee0d6] text-[#5c3f42] font-bold uppercase text-[10px] tracking-wider">
                            <tr>
                              <th className="p-3.5">Turma & Ciclo</th>
                              <th className="p-3.5">Lotação / Rácio</th>
                              <th className="p-3.5">Educadora Titular (Tia)</th>
                              <th className="p-3.5">Áreas Lúdicas</th>
                              <th className="p-3.5 text-right">Ações</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#eee0d6]">
                            {classSortMode === 'type_alpha'
                              ? groupedFilteredClasses.map((group) => (
                                  <React.Fragment key={group.label}>
                                    <tr className="bg-[#fff8f5]/90">
                                      <td colSpan={5} className="px-3.5 py-2">
                                        <div className="flex items-center justify-between">
                                          <span className="text-[11px] font-extrabold uppercase tracking-wider text-[#ed145b]">
                                            {group.label}
                                          </span>
                                          <span className="text-[11px] font-bold text-[#8c6b6d]">
                                            {group.items.length} turma{group.items.length === 1 ? '' : 's'} · A–Z
                                          </span>
                                        </div>
                                      </td>
                                    </tr>
                                    {group.items.map((item) => (
                                      <tr key={item.id} className="hover:bg-[#fff1e7]/70 transition-colors">
                                        <td className="p-3.5">
                                          <p className="font-bold text-[#211a14]">{item.name}</p>
                                          <span className="text-[10px] font-semibold text-[#5c3f42] block">
                                            {item.cycle} • {item.room}
                                          </span>
                                        </td>
                                        <td className="p-3.5">
                                          <div className="flex items-center gap-2">
                                            <span className={`font-bold ${item.enrolled >= item.capacity ? 'text-[#ed145b]' : 'text-[#211a14]'}`}>
                                              {item.enrolled} / {item.capacity}
                                            </span>
                                            <span className="text-[10px] bg-[#faebe1] text-[#5c3f42] px-2 py-0.5 rounded-md font-semibold">
                                              {item.ratio}
                                            </span>
                                          </div>
                                          <span className="text-[10px] text-[#8c6b6d] block mt-0.5">{item.schedule}</span>
                                        </td>
                                        <td className="p-3.5">
                                          <span className="font-bold text-[#211a14] block">{formatEducatorName(item.lead_teacher)}</span>
                                        </td>
                                        <td className="p-3.5">
                                          <div className="flex flex-wrap gap-1 max-w-xs">
                                            {(item.subjects || []).map((sub, idx) => (
                                              <span key={idx} className="text-[10px] bg-pink-50 text-[#ed145b] px-1.5 py-0.5 rounded font-semibold">
                                                {sub}
                                              </span>
                                            ))}
                                          </div>
                                        </td>
                                        <td className="p-3.5 text-right whitespace-nowrap">
                                          <div className="inline-flex items-center justify-end gap-1.5">
                                            <button
                                              type="button"
                                              onClick={() => {
                                                setBatchStudentInitialClassId(item.id);
                                                setBatchStudentModalOpen(true);
                                              }}
                                              className="px-2.5 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 font-bold text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                            >
                                              <Users className="w-3 h-3 text-[#fd9924]" />
                                              <span>Matricular Alunos</span>
                                            </button>
                                            <button
                                              type="button"
                                              onClick={() => openDeleteClassModal(item)}
                                              title={`Eliminar turma ${item.name}`}
                                              aria-label={`Eliminar turma ${item.name}`}
                                              className="px-2.5 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-bold text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                            >
                                              <Trash2 className="w-3 h-3" />
                                              <span>Eliminar</span>
                                            </button>
                                          </div>
                                        </td>
                                      </tr>
                                    ))}
                                  </React.Fragment>
                                ))
                              : filteredClasses.map((item) => (
                                  <tr key={item.id} className="hover:bg-[#fff1e7]/70 transition-colors">
                                    <td className="p-3.5">
                                      <p className="font-bold text-[#211a14]">{item.name}</p>
                                      <span className="text-[10px] font-semibold text-[#5c3f42] block">
                                        {item.cycle} • {item.room}
                                      </span>
                                    </td>
                                    <td className="p-3.5">
                                      <div className="flex items-center gap-2">
                                        <span className={`font-bold ${item.enrolled >= item.capacity ? 'text-[#ed145b]' : 'text-[#211a14]'}`}>
                                          {item.enrolled} / {item.capacity}
                                        </span>
                                        <span className="text-[10px] bg-[#faebe1] text-[#5c3f42] px-2 py-0.5 rounded-md font-semibold">
                                          {item.ratio}
                                        </span>
                                      </div>
                                      <span className="text-[10px] text-[#8c6b6d] block mt-0.5">{item.schedule}</span>
                                    </td>
                                    <td className="p-3.5">
                                      <span className="font-bold text-[#211a14] block">{formatEducatorName(item.lead_teacher)}</span>
                                    </td>
                                    <td className="p-3.5">
                                      <div className="flex flex-wrap gap-1 max-w-xs">
                                        {(item.subjects || []).map((sub, idx) => (
                                          <span key={idx} className="text-[10px] bg-pink-50 text-[#ed145b] px-1.5 py-0.5 rounded font-semibold">
                                            {sub}
                                          </span>
                                        ))}
                                      </div>
                                    </td>
                                    <td className="p-3.5 text-right whitespace-nowrap">
                                      <div className="inline-flex items-center justify-end gap-1.5">
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setBatchStudentInitialClassId(item.id);
                                            setBatchStudentModalOpen(true);
                                          }}
                                          className="px-2.5 py-1.5 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 font-bold text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                        >
                                          <Users className="w-3 h-3 text-[#fd9924]" />
                                          <span>Matricular Alunos</span>
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => openDeleteClassModal(item)}
                                          title={`Eliminar turma ${item.name}`}
                                          aria-label={`Eliminar turma ${item.name}`}
                                          className="px-2.5 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-bold text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                        >
                                          <Trash2 className="w-3 h-3" />
                                          <span>Eliminar</span>
                                        </button>
                                      </div>
                                    </td>
                                  </tr>
                                ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  {/* Enrolled Students Table */}
                  <div className="bg-white rounded-2xl border border-[#eee0d6] overflow-hidden shadow-xs">
                    <div className="p-4 border-b border-[#eee0d6] bg-[#fff8f5] flex items-center justify-between">
                      <h4 className="font-bold text-sm text-[#211a14] font-['Quicksand']">
                        Crianças Matriculadas ({filteredStudents.length})
                      </h4>
                    </div>
                    {filteredStudents.length === 0 ? (
                      <div className="p-8 text-center text-xs text-[#5c3f42]">
                        Nenhuma criança matriculada ainda. Clique em "Matricular Criança" acima.
                      </div>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-[#fff8f5] border-b border-[#eee0d6] text-[#5c3f42] font-bold uppercase text-[10px] tracking-wider">
                            <tr>
                              <th className="p-3.5 w-14">Nº</th>
                              <th className="p-3.5">Criança & Idade</th>
                              <th className="p-3.5">Turma & Tia</th>
                              <th className="p-3.5">Encarregado & Contacto</th>
                              <th className="p-3.5">Alergias / Cuidados</th>
                              <th className="p-3.5 text-right">Ações</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#eee0d6]">
                            {filteredStudents.map((st) => (
                              <tr key={st.id} className="hover:bg-[#fff1e7]/70 transition-colors">
                                <td className="p-3.5 font-bold text-[#8c6b6d]">#{st.student_number}</td>
                                <td className="p-3.5">
                                  <p className="font-bold text-[#211a14]">{st.name}</p>
                                  <span className="text-[10px] text-[#5c3f42]">{st.age}</span>
                                </td>
                                <td className="p-3.5">
                                  <p className="font-semibold text-[#211a14]">{st.classroom_name}</p>
                                  <span className="text-[10px] text-[#00a6c0] font-bold">{formatEducatorName(st.teacher_name)}</span>
                                </td>
                                <td className="p-3.5">
                                  <p className="text-[#5c3f42] font-semibold">{st.responsible_name}</p>
                                  <div className="flex flex-wrap items-center gap-1.5 mt-0.5">
                                    {st.guardian_relationship ? (
                                      <span className="inline-block px-2 py-0.5 rounded bg-amber-50 text-amber-900 border border-amber-200 font-bold text-[10px]">
                                        {st.guardian_relationship}
                                      </span>
                                    ) : (
                                      <span className="text-[10px] text-[#8c6b6d]">Relação a definir</span>
                                    )}
                                    {st.guardian_phone ? (
                                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 font-semibold text-[10px]">
                                        <Phone className="w-2.5 h-2.5" />
                                        {st.guardian_phone}
                                      </span>
                                    ) : (
                                      <span className="text-[10px] text-[#8c6b6d]">• Sem telefone</span>
                                    )}
                                  </div>
                                </td>
                                <td className="p-3.5">
                                  {st.allergies && st.allergies.length > 0 ? (
                                    <span className="px-2 py-0.5 rounded bg-rose-50 text-rose-700 text-[10px] font-bold">
                                      {st.allergies.join(', ')}
                                    </span>
                                  ) : (
                                    <span className="text-[10px] text-[#8c6b6d]">Sem restrições</span>
                                  )}
                                </td>
                                <td className="p-3.5 text-right">
                                  <button
                                    type="button"
                                    onClick={() => handleOpenEditStudent(st)}
                                    className="px-2.5 py-1 rounded-lg bg-sky-50 hover:bg-sky-100 text-[#00a6c0] font-bold text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                  >
                                    <Pencil className="w-3 h-3" />
                                    <span>Editar</span>
                                  </button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* SECÇÃO 3: GESTÃO FINANCEIRA INTEGRADA */}
              {activeSection === 'finance' && (
                <div className="space-y-5 animate-in fade-in duration-150">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <h3 className="text-base sm:text-lg font-extrabold font-['Quicksand'] text-[#211a14]">
                        Gestão Financeira & Tesouraria Escolar (Kz)
                      </h3>
                      <p className="text-xs text-[#5c3f42]">
                        Receitas de propinas, despesas operacionais e folha salarial, controlo de atrasos, SAF-T (AO) e FactPlus
                      </p>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={handleExportFinanceCsv}
                        className="min-h-[38px] px-3 py-1.5 rounded-xl bg-white border border-[#eee0d6] hover:bg-[#fff8f5] text-[#211a14] font-bold text-xs flex items-center gap-1.5 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5 text-[#5c3f42]" />
                        <span>Exportar CSV</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setSaftModalOpen(true)}
                        className="min-h-[38px] px-3 py-1.5 rounded-xl bg-[#faebe1] hover:bg-[#f4e6db] text-[#5c3f42] font-bold text-xs flex items-center gap-1.5 cursor-pointer"
                      >
                        <FileSpreadsheet className="w-3.5 h-3.5" />
                        <span>SAF-T (AO)</span>
                      </button>

                      <button
                        type="button"
                        onClick={openImportFactPlusModal}
                        className="min-h-[38px] px-3 py-1.5 rounded-xl bg-sky-50 border border-sky-200 hover:bg-sky-100 text-[#00a6c0] font-bold text-xs flex items-center gap-1.5 cursor-pointer"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        <span>Importar FactPlus</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setAddExpenseModalOpen(true)}
                        className="min-h-[38px] px-3 py-1.5 rounded-xl bg-[#211a14] hover:bg-[#382b22] text-white font-bold text-xs flex items-center gap-1.5 shadow-sm cursor-pointer"
                      >
                        <TrendingDown className="w-3.5 h-3.5 text-amber-400" />
                        <span>Registar Despesa</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setAddInvoiceModalOpen(true)}
                        className="min-h-[38px] px-3 py-1.5 rounded-xl bg-[#ed145b] hover:bg-pink-600 text-white font-bold text-xs flex items-center gap-1.5 shadow-sm cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Emitir Fatura</span>
                      </button>
                    </div>
                  </div>

                  {/* Painel Estratégico de Tesouraria (4 KPIs) */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    <div className="bg-white rounded-2xl border border-[#eee0d6] p-4 shadow-xs">
                      <div className="flex items-center justify-between text-[11px] font-bold text-[#8c6b6d]">
                        <span>Receitas Liquidadas</span>
                        <TrendingUp className="w-4 h-4 text-emerald-600" />
                      </div>
                      <span className="text-lg font-extrabold text-emerald-700 tabular-nums block mt-1">
                        Kz {metrics.totalPaid.toLocaleString('pt-PT')}
                      </span>
                      <span className="text-[11px] text-[#5c3f42]">
                        {metrics.paidPct}% de Kz {metrics.totalBilled.toLocaleString('pt-PT')} faturados
                      </span>
                    </div>

                    <div className="bg-white rounded-2xl border border-[#eee0d6] p-4 shadow-xs">
                      <div className="flex items-center justify-between text-[11px] font-bold text-[#8c6b6d]">
                        <span>Contas a Receber</span>
                        <CreditCard className="w-4 h-4 text-amber-600" />
                      </div>
                      <span className="text-lg font-extrabold text-amber-700 tabular-nums block mt-1">
                        Kz {metrics.totalPending.toLocaleString('pt-PT')}
                      </span>
                      <span className="text-[11px] text-[#5c3f42]">
                        {metrics.pendingCount} fatura(s) pendentes ou em aviso
                      </span>
                    </div>

                    <div className="bg-white rounded-2xl border border-[#eee0d6] p-4 shadow-xs">
                      <div className="flex items-center justify-between text-[11px] font-bold text-[#8c6b6d]">
                        <span>Despesas & Folha (Saídas)</span>
                        <TrendingDown className="w-4 h-4 text-[#ed145b]" />
                      </div>
                      <span className="text-lg font-extrabold text-[#211a14] tabular-nums block mt-1">
                        Kz {metrics.totalExpensesPaid.toLocaleString('pt-PT')}
                      </span>
                      <span className="text-[11px] text-[#5c3f42]">
                        {expensesList.length} lançamento(s) · Kz {metrics.totalExpensesCommitted.toLocaleString('pt-PT')} por pagar
                      </span>
                    </div>

                    <div className="bg-white rounded-2xl border border-[#eee0d6] p-4 shadow-xs">
                      <div className="flex items-center justify-between text-[11px] font-bold text-[#8c6b6d]">
                        <span>Saldo Líquido de Caixa</span>
                        <Wallet className="w-4 h-4 text-[#00a6c0]" />
                      </div>
                      <span
                        className={`text-lg font-extrabold tabular-nums block mt-1 ${
                          metrics.netCashBalance >= 0 ? 'text-emerald-700' : 'text-rose-700'
                        }`}
                      >
                        Kz {metrics.netCashBalance.toLocaleString('pt-PT')}
                      </span>
                      <span className="text-[11px] text-[#5c3f42]">
                        {certifiedInvoicesCount} / {financialRecords.length} certificadas FactPlus
                      </span>
                    </div>
                  </div>

                  {/* Navegação por Sub-módulos da Gestão Financeira */}
                  <div className="bg-white rounded-2xl border border-[#eee0d6] p-1.5 flex items-center gap-1 overflow-x-auto">
                    {(
                      [
                        { id: 'visao', label: 'Balanço & Tesouraria' },
                        { id: 'faturas', label: `Faturação & FactPlus (${financialRecords.length})` },
                        { id: 'historico', label: `Histórico de Faturas (${financialRecords.length})` },
                        { id: 'despesas', label: `Despesas & Folha (${expensesList.length})` },
                        { id: 'inadimplencia', label: `Cobrança & Atrasos (${collectionsQueue.length})` }
                      ] as const
                    ).map((sub) => (
                      <button
                        key={sub.id}
                        type="button"
                        onClick={() => setFinanceSubTab(sub.id)}
                        className={`px-3.5 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition-colors cursor-pointer ${
                          financeSubTab === sub.id
                            ? 'bg-[#ed145b] text-white shadow-xs'
                            : 'text-[#5c3f42] hover:bg-[#fff1e7] hover:text-[#211a14]'
                        }`}
                      >
                        {sub.label}
                      </button>
                    ))}
                  </div>

                  {/* SUB-ABA 1: BALANÇO & TESOURARIA */}
                  {financeSubTab === 'visao' && (
                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                      {/* Distribuição de Despesas vs Entradas */}
                      <div className="lg:col-span-5 bg-white rounded-2xl border border-[#eee0d6] p-5 space-y-4 shadow-xs">
                        <div className="flex items-center justify-between">
                          <div>
                            <h4 className="font-bold text-sm text-[#211a14] font-['Quicksand']">
                              Estrutura de Custos & Fluxo
                            </h4>
                            <p className="text-[11px] text-[#5c3f42]">
                              Peso de cada categoria de despesa face às receitas
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => setAddExpenseModalOpen(true)}
                            className="text-[11px] font-bold text-[#ed145b] hover:underline cursor-pointer"
                          >
                            + Nova Despesa
                          </button>
                        </div>

                        <div className="p-3.5 rounded-xl bg-[#fff8f5] border border-[#eee0d6] space-y-2 text-xs">
                          <div className="flex justify-between">
                            <span className="text-[#5c3f42]">Total Entradas Liquidadas</span>
                            <strong className="text-emerald-700 tabular-nums">
                              + Kz {metrics.totalPaid.toLocaleString('pt-PT')}
                            </strong>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-[#5c3f42]">Total Saídas (Pagas + Agendadas)</span>
                            <strong className="text-rose-700 tabular-nums">
                              - Kz {(metrics.totalExpensesPaid + metrics.totalExpensesCommitted).toLocaleString('pt-PT')}
                            </strong>
                          </div>
                          <div className="flex justify-between pt-2 border-t border-[#eee0d6] text-sm">
                            <span className="font-bold text-[#211a14]">Resultado Operacional</span>
                            <strong className={metrics.netCashBalance >= 0 ? 'text-emerald-700' : 'text-rose-700'}>
                              Kz {metrics.netCashBalance.toLocaleString('pt-PT')}
                            </strong>
                          </div>
                        </div>

                        <div className="space-y-2.5">
                          <p className="text-[11px] font-bold uppercase text-[#8c6b6d]">Despesas por Categoria</p>
                          {expensesByCategory.length === 0 ? (
                            <div className="p-4 rounded-xl bg-[#fff8f5] border border-[#eee0d6] text-xs text-[#5c3f42] text-center">
                              Nenhuma despesa registada ainda. Registe salários, cantina ou renda para acompanhar a margem da escola.
                            </div>
                          ) : (
                            expensesByCategory.map((item) => (
                              <div key={item.category} className="space-y-1 text-xs">
                                <div className="flex justify-between">
                                  <span className="font-semibold text-[#211a14]">{item.category}</span>
                                  <span className="font-bold tabular-nums text-[#5c3f42]">
                                    Kz {item.total.toLocaleString('pt-PT')} ({item.pct}%)
                                  </span>
                                </div>
                                <div className="w-full h-2 bg-[#faebe1] rounded-full overflow-hidden">
                                  <div
                                    className="h-full bg-[#ed145b] rounded-full"
                                    style={{ width: `${Math.max(4, item.pct)}%` }}
                                  />
                                </div>
                              </div>
                            ))
                          )}
                        </div>
                      </div>

                      {/* Desempenho Financeiro por Turma */}
                      <div className="lg:col-span-7 bg-white rounded-2xl border border-[#eee0d6] overflow-hidden shadow-xs">
                        <div className="px-5 py-4 border-b border-[#eee0d6] flex items-center justify-between gap-2">
                          <div>
                            <h4 className="font-bold text-sm text-[#211a14] font-['Quicksand']">
                              Receita & Cobrança por Turma
                            </h4>
                            <p className="text-[11px] text-[#5c3f42]">
                              Comparativo entre valor faturado, cobrado e pendente em cada sala
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => setBatchInvoiceModalOpen(true)}
                            className="text-xs font-bold text-[#00a6c0] hover:underline cursor-pointer"
                          >
                            Gerar Mensalidades
                          </button>
                        </div>

                        {classroomFinancialSummary.length === 0 ? (
                          <div className="p-6 text-center text-xs text-[#5c3f42]">
                            Sem turmas ou lançamentos registados ainda.
                          </div>
                        ) : (
                          <div className="overflow-x-auto">
                            <table className="w-full text-left text-xs">
                              <thead className="bg-[#fff8f5] border-b border-[#eee0d6] text-[#5c3f42] font-bold uppercase text-[10px]">
                                <tr>
                                  <th className="p-3.5">Turma</th>
                                  <th className="p-3.5 text-center">Alunos</th>
                                  <th className="p-3.5 text-right">Faturado</th>
                                  <th className="p-3.5 text-right">Recebido</th>
                                  <th className="p-3.5 text-right">Pendente</th>
                                  <th className="p-3.5 text-right">Cobrança</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-[#eee0d6]">
                                {classroomFinancialSummary.map((row) => (
                                  <tr key={row.name} className="hover:bg-[#fff1e7]/60">
                                    <td className="p-3.5 font-bold text-[#211a14]">{row.name}</td>
                                    <td className="p-3.5 text-center text-[#5c3f42]">{row.enrolled}</td>
                                    <td className="p-3.5 text-right tabular-nums text-[#211a14]">
                                      Kz {row.billed.toLocaleString('pt-PT')}
                                    </td>
                                    <td className="p-3.5 text-right tabular-nums font-bold text-emerald-700">
                                      Kz {row.paid.toLocaleString('pt-PT')}
                                    </td>
                                    <td className="p-3.5 text-right tabular-nums font-bold text-amber-700">
                                      Kz {row.pending.toLocaleString('pt-PT')}
                                    </td>
                                    <td className="p-3.5 text-right font-bold tabular-nums text-[#00a6c0]">
                                      {row.collectionPct}%
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* SUB-ABA 2: FATURAÇÃO & FACTPLUS */}
                  {financeSubTab === 'faturas' && (
                    <div className="space-y-4">
                      {/* Estado da Integração FactPlus */}
                      <div
                        className={`rounded-xl border px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs ${
                          factPlusStatus?.configured
                            ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                            : 'bg-amber-50/80 border-amber-200 text-amber-900'
                        }`}
                      >
                        <div className="flex items-start sm:items-center gap-2.5">
                          {factPlusStatus?.configured ? (
                            <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5 sm:mt-0" />
                          ) : (
                            <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5 sm:mt-0" />
                          )}
                          <div>
                            <p className="font-bold">
                              {factPlusStatus?.configured
                                ? 'Faturação Eletrónica FactPlus (Angola AGT) ativa'
                                : 'Pré-validação AGT ativa • Certificação online pendente'}
                            </p>
                            <p className="text-[11px] opacity-85">
                              {factPlusStatus?.configured
                                ? 'Clique em "FactPlus" em qualquer fatura para validar ou consultar o estado fiscal.'
                                : 'A pré-validação fiscal AGT local está ativa. A certificação online fica disponível assim que for ativada no servidor.'}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 flex-wrap shrink-0">
                          <button
                            type="button"
                            onClick={openImportFactPlusModal}
                            className="px-3 py-1.5 rounded-lg bg-[#00a6c0] hover:bg-cyan-700 text-white font-bold text-[11px] flex items-center gap-1.5 cursor-pointer shrink-0"
                          >
                            <Upload className="w-3.5 h-3.5" />
                            <span>Importar do FactPlus</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              setVerifyRefResult(null);
                              setVerifyRefInput('');
                              setVerifyRefRecordId('');
                              setVerifyRefModalOpen(true);
                            }}
                            className="px-3 py-1.5 rounded-lg bg-white border border-[#eee0d6] text-[#211a14] font-bold text-[11px] flex items-center gap-1.5 cursor-pointer shrink-0"
                          >
                            <ShieldCheck className="w-3.5 h-3.5 text-[#00a6c0]" />
                            <span>Validar Referência</span>
                          </button>
                        </div>
                      </div>

                      {/* Filtros de Estado e Turma */}
                      <div className="bg-white rounded-2xl border border-[#eee0d6] p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="flex items-center gap-1.5 flex-wrap" role="tablist" aria-label="Filtrar faturas por estado">
                          {(
                            [
                              { id: 'todas', label: `Todas (${financialRecords.length})` },
                              {
                                id: 'Pendente',
                                label: `Pendentes (${financialRecords.filter((f) => f.status === 'Pendente').length})`
                              },
                              {
                                id: 'Aviso Enviado',
                                label: `Avisos (${financialRecords.filter((f) => f.status === 'Aviso Enviado').length})`
                              },
                              {
                                id: 'Liquidado',
                                label: `Liquidadas (${financialRecords.filter((f) => f.status === 'Liquidado').length})`
                              }
                            ] as const
                          ).map((tab) => (
                            <button
                              key={tab.id}
                              type="button"
                              onClick={() => setFinanceStatusFilter(tab.id)}
                              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                                financeStatusFilter === tab.id
                                  ? 'bg-[#211a14] text-white'
                                  : 'bg-[#fff8f5] text-[#5c3f42] hover:bg-[#faebe1]'
                              }`}
                            >
                              {tab.label}
                            </button>
                          ))}
                        </div>

                        <div className="flex items-center gap-2 text-xs">
                          <label htmlFor="finance-class-filter" className="font-bold text-[#5c3f42] whitespace-nowrap">
                            Turma:
                          </label>
                          <select
                            id="finance-class-filter"
                            value={financeClassFilter}
                            onChange={(e) => setFinanceClassFilter(e.target.value)}
                            className="px-3 py-1.5 rounded-xl border border-[#eee0d6] bg-[#fff8f5] text-[#211a14] font-semibold"
                          >
                            <option value="todas">Todas as turmas</option>
                            {groupedAllClassrooms.map((group) => (
                              <optgroup key={group.label} label={group.label}>
                                {group.items.map((c) => (
                                  <option key={c.id} value={c.name}>
                                    {c.name}
                                  </option>
                                ))}
                              </optgroup>
                            ))}
                          </select>
                        </div>
                      </div>

                      <div className="bg-white rounded-2xl border border-[#eee0d6] overflow-hidden shadow-xs">
                        {filteredFinance.length === 0 ? (
                          <div className="p-8 text-center text-xs text-[#5c3f42]">
                            Nenhum lançamento financeiro encontrado para os filtros aplicados.
                          </div>
                        ) : (
                          <div className="overflow-x-auto">
                            <table className="w-full text-left text-xs">
                              <thead className="bg-[#fff8f5] border-b border-[#eee0d6] text-[#5c3f42] font-bold uppercase text-[10px] tracking-wider">
                                <tr>
                                  <th className="p-3.5">Criança & Turma</th>
                                  <th className="p-3.5">Responsável & Descrição</th>
                                  <th className="p-3.5">Documento & Método</th>
                                  <th className="p-3.5">Valor (Kz) & Vencimento</th>
                                  <th className="p-3.5">Estado / FactPlus</th>
                                  <th className="p-3.5 text-right">Ações</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-[#eee0d6]">
                                {filteredFinance.map((record) => {
                                  const isValidating = validatingInvoiceId === record.id;
                                  const isElectronicDoc = getInvoiceDocTypeCode(record.invoice_number) === 'FE';
                                  const isFactPlusOk =
                                    record.factplus_status?.includes('Certificada') ||
                                    record.factplus_status?.includes('Validada');
                                  const isFactPlusPending =
                                    record.factplus_status?.includes('Local') ||
                                    record.factplus_status?.includes('Pendente') ||
                                    record.factplus_status?.includes('Pronta');
                                  const isFactPlusCanceled = record.factplus_status?.includes('Anulada');
                                  const taxRateVal = Number.isFinite(Number(record.tax_rate)) ? Number(record.tax_rate) : 0;
                                  const taxExemptionVal = record.tax_exemption_code || 'M10';
                                  const docCurrency = record.currency || 'AOA';
                                  return (
                                    <tr key={record.id} className="hover:bg-[#fff1e7]/70 transition-colors">
                                      <td className="p-3.5">
                                        <p className="font-bold text-[#211a14]">{record.student_name}</p>
                                        <span className="text-[10px] text-[#5c3f42]">{record.class_group}</span>
                                      </td>
                                      <td className="p-3.5">
                                        <span className="font-bold text-[#211a14] block">{record.guardian_name}</span>
                                        <span className="text-[11px] text-[#5c3f42] block">{record.description}</span>
                                        <span className="text-[10px] text-[#8c6b6d] font-mono">
                                          NIF: {record.nif} • {taxRateVal === 0 ? `IVA 0% (${taxExemptionVal})` : `IVA ${taxRateVal}%`}
                                        </span>
                                      </td>
                                      <td className="p-3.5">
                                        <div className="flex items-center gap-1.5">
                                          <span className="font-bold text-[#211a14] font-mono">{record.invoice_number}</span>
                                          {isElectronicDoc && (
                                            <span className="px-1.5 py-0.5 rounded bg-sky-100 text-sky-900 font-extrabold text-[9px] uppercase tracking-wide">
                                              FE
                                            </span>
                                          )}
                                        </div>
                                        <span className="font-semibold text-[#5c3f42] flex items-center gap-1 mt-0.5">
                                          <CreditCard className="w-3.5 h-3.5 text-[#8c6b6d]" />
                                          {record.payment_method}
                                        </span>
                                        {record.factplus_reference && (
                                          <span className="text-[10px] text-[#00a6c0] font-mono font-bold block mt-0.5">
                                            FactPlus Ref: {record.factplus_reference}
                                          </span>
                                        )}
                                      </td>
                                      <td className="p-3.5">
                                        <span className="font-bold text-[#211a14] tabular-nums">
                                          {docCurrency === 'AOA' ? 'Kz' : docCurrency}{' '}
                                          {Number(record.amount).toLocaleString('pt-PT')}
                                        </span>
                                        <span className="text-[10px] text-[#5c3f42] block">
                                          {record.paid_date ? `Pago: ${record.paid_date}` : `Venc: ${record.due_date}`}
                                        </span>
                                      </td>
                                      <td className="p-3.5 space-y-1">
                                        <span
                                          className={`px-2.5 py-0.5 rounded-md font-bold text-[10px] inline-block ${
                                            record.status === 'Liquidado'
                                              ? 'bg-emerald-100 text-emerald-800'
                                              : record.status === 'Aviso Enviado'
                                              ? 'bg-rose-100 text-rose-800'
                                              : 'bg-amber-100 text-amber-800'
                                          }`}
                                        >
                                          {record.status}
                                        </span>
                                        {record.factplus_status && (
                                          <span
                                            title={record.factplus_message || undefined}
                                            className={`px-2 py-0.5 rounded-md font-bold text-[10px] block w-fit ${
                                              isFactPlusOk
                                                ? 'bg-sky-100 text-sky-900'
                                                : isFactPlusPending
                                                ? 'bg-amber-50 text-amber-900 border border-amber-200'
                                                : isFactPlusCanceled
                                                ? 'bg-stone-200 text-stone-700'
                                                : 'bg-rose-100 text-rose-800'
                                            }`}
                                          >
                                            {record.factplus_status}
                                          </span>
                                        )}
                                      </td>
                                      <td className="p-3.5 text-right space-x-1.5 whitespace-nowrap">
                                        <button
                                          type="button"
                                          disabled={isValidating}
                                          onClick={() => handleValidateFactPlus(record)}
                                          className="px-2.5 py-1 bg-sky-50 hover:bg-sky-100 text-[#00a6c0] rounded-lg font-bold text-[11px] transition-colors inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                                        >
                                          {isValidating ? (
                                            <RefreshCw className="w-3 h-3 animate-spin" />
                                          ) : (
                                            <ShieldCheck className="w-3 h-3" />
                                          )}
                                          <span>
                                            {isValidating
                                              ? 'A validar...'
                                              : record.factplus_reference
                                              ? 'Estado FactPlus'
                                              : isElectronicDoc
                                              ? 'Certificar FE'
                                              : 'FactPlus'}
                                          </span>
                                        </button>
                                        {record.status === 'Pendente' && (
                                          <button
                                            type="button"
                                            onClick={() => handleSendInvoiceReminder(record)}
                                            className="px-2.5 py-1 bg-amber-50 hover:bg-amber-100 text-amber-800 rounded-lg font-bold text-[11px] transition-colors cursor-pointer"
                                          >
                                            Aviso
                                          </button>
                                        )}
                                        {record.status !== 'Liquidado' && (
                                          <button
                                            type="button"
                                            onClick={() => handleMarkInvoicePaid(record)}
                                            className="px-2.5 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 rounded-lg font-bold text-[11px] transition-colors cursor-pointer"
                                          >
                                            Liquidar
                                          </button>
                                        )}
                                        <button
                                          type="button"
                                          onClick={() => setReceiptModalRecord(record)}
                                          className="px-2.5 py-1 bg-pink-50 hover:bg-pink-100 text-[#ed145b] rounded-lg font-bold text-[11px] transition-colors inline-flex items-center gap-1 cursor-pointer"
                                        >
                                          <Printer className="w-3 h-3" />
                                          <span>Fatura / Recibo</span>
                                        </button>
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* SUB-ABA 2B: PAINEL DE VISUALIZAÇÃO DE HISTÓRICO DE FATURAS */}
                  {financeSubTab === 'historico' && (
                    <div className="space-y-4">
                      {/* Cabeçalho & Resumo do Histórico Filtrado */}
                      <div className="bg-white rounded-2xl border border-[#eee0d6] overflow-hidden">
                        <div className="px-5 py-4 border-b border-[#eee0d6] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                          <div>
                            <h4 className="font-bold text-sm text-[#211a14] font-['Quicksand'] flex items-center gap-2">
                              <History className="w-4 h-4 text-[#00a6c0]" />
                              <span>Histórico Completo de Faturas</span>
                            </h4>
                            <p className="text-[11px] text-[#5c3f42] mt-0.5">
                              Consulte faturas emitidas, pendentes ou canceladas e filtre por intervalo de datas ou aluno
                            </p>
                          </div>

                          <div className="flex items-center gap-2 flex-wrap shrink-0">
                            <button
                              type="button"
                              onClick={openImportFactPlusModal}
                              className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-sky-50 border border-sky-200 hover:bg-sky-100 text-[#00a6c0] font-bold text-xs flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                            >
                              <Upload className="w-3.5 h-3.5" />
                              <span>Importar FactPlus</span>
                            </button>
                            <button
                              type="button"
                              onClick={handleExportHistoryCsv}
                              disabled={filteredHistoryInvoices.length === 0}
                              className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-[#fff8f5] border border-[#eee0d6] hover:bg-[#faebe1] text-[#211a14] font-bold text-xs flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
                            >
                              <Download className="w-3.5 h-3.5 text-[#5c3f42]" />
                              <span>Exportar CSV ({filteredHistoryStats.totalCount})</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setAddInvoiceModalOpen(true)}
                              className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-[#ed145b] hover:bg-pink-600 text-white font-bold text-xs flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
                            >
                              <Plus className="w-3.5 h-3.5" />
                              <span>Emitir Fatura</span>
                            </button>
                          </div>
                        </div>

                        {/* Métricas do Histórico Filtrado com Divisores Finos */}
                        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-[#eee0d6] bg-[#fffcf9]">
                          <div className="p-4">
                            <span className="text-[11px] font-bold text-[#8c6b6d] block">
                              Faturas na Vista
                            </span>
                            <p className="text-lg font-extrabold font-['Quicksand'] tabular-nums text-[#211a14] mt-0.5">
                              {filteredHistoryStats.totalCount}
                            </p>
                            <span className="text-[11px] text-[#5c3f42] tabular-nums">
                              Kz {filteredHistoryStats.totalAmount.toLocaleString('pt-PT')}
                            </span>
                          </div>

                          <div className="p-4">
                            <span className="text-[11px] font-bold text-[#8c6b6d] block">
                              Emitidas (Liquidadas / FactPlus)
                            </span>
                            <p className="text-lg font-extrabold font-['Quicksand'] tabular-nums text-emerald-700 mt-0.5">
                              {filteredHistoryStats.emitidaCount}
                            </p>
                            <span className="text-[11px] text-[#5c3f42] tabular-nums">
                              Kz {filteredHistoryStats.emitidaAmount.toLocaleString('pt-PT')}
                            </span>
                          </div>

                          <div className="p-4">
                            <span className="text-[11px] font-bold text-[#8c6b6d] block">
                              Pendentes
                            </span>
                            <p className="text-lg font-extrabold font-['Quicksand'] tabular-nums text-amber-700 mt-0.5">
                              {filteredHistoryStats.pendenteCount}
                            </p>
                            <span className="text-[11px] text-[#5c3f42] tabular-nums">
                              Kz {filteredHistoryStats.pendenteAmount.toLocaleString('pt-PT')}
                            </span>
                          </div>

                          <div className="p-4">
                            <span className="text-[11px] font-bold text-[#8c6b6d] block">
                              Canceladas
                            </span>
                            <p className="text-lg font-extrabold font-['Quicksand'] tabular-nums text-rose-700 mt-0.5">
                              {filteredHistoryStats.canceladaCount}
                            </p>
                            <span className="text-[11px] text-[#5c3f42] tabular-nums">
                              Kz {filteredHistoryStats.canceladaAmount.toLocaleString('pt-PT')}
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* Barra de Filtros: Estado, Aluno e Intervalo de Datas */}
                      <div className="bg-white rounded-2xl border border-[#eee0d6] p-4 space-y-3">
                        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                          <div
                            className="flex items-center gap-1.5 flex-wrap"
                            role="tablist"
                            aria-label="Filtrar histórico de faturas por estado"
                          >
                            {(
                              [
                                { id: 'todos', label: `Todas (${historyCounts.todos})` },
                                { id: 'pendente', label: `Pendente (${historyCounts.pendente})` },
                                { id: 'emitida', label: `Emitida (${historyCounts.emitida})` },
                                { id: 'cancelada', label: `Cancelada (${historyCounts.cancelada})` }
                              ] as const
                            ).map((tab) => (
                              <button
                                key={tab.id}
                                type="button"
                                onClick={() => setHistoryStateFilter(tab.id)}
                                className={`min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-bold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                                  historyStateFilter === tab.id
                                    ? 'bg-[#211a14] text-white'
                                    : 'bg-[#fff8f5] text-[#5c3f42] hover:bg-[#faebe1]'
                                }`}
                              >
                                {tab.label}
                              </button>
                            ))}
                          </div>

                          <div className="flex items-center gap-1.5 flex-wrap">
                            <button
                              type="button"
                              onClick={() => {
                                setHistoryDateFrom(todayIsoDate);
                                setHistoryDateTo(todayIsoDate);
                              }}
                              className="px-2.5 py-1.5 rounded-lg bg-[#fff8f5] hover:bg-[#faebe1] border border-[#eee0d6] text-[11px] font-bold text-[#5c3f42] whitespace-nowrap cursor-pointer"
                            >
                              Hoje
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                const end = new Date();
                                const start = new Date();
                                start.setDate(end.getDate() - 7);
                                setHistoryDateFrom(start.toISOString().slice(0, 10));
                                setHistoryDateTo(end.toISOString().slice(0, 10));
                              }}
                              className="px-2.5 py-1.5 rounded-lg bg-[#fff8f5] hover:bg-[#faebe1] border border-[#eee0d6] text-[11px] font-bold text-[#5c3f42] whitespace-nowrap cursor-pointer"
                            >
                              Últimos 7 dias
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                const now = new Date();
                                const firstDay = new Date(now.getFullYear(), now.getMonth(), 1)
                                  .toISOString()
                                  .slice(0, 10);
                                setHistoryDateFrom(firstDay);
                                setHistoryDateTo(now.toISOString().slice(0, 10));
                              }}
                              className="px-2.5 py-1.5 rounded-lg bg-[#fff8f5] hover:bg-[#faebe1] border border-[#eee0d6] text-[11px] font-bold text-[#5c3f42] whitespace-nowrap cursor-pointer"
                            >
                              Este Mês
                            </button>
                            {(historyStateFilter !== 'todos' ||
                              historyStudentFilter !== 'todos' ||
                              historyQuery.trim() !== '' ||
                              historyDateFrom !== '' ||
                              historyDateTo !== '') && (
                              <button
                                type="button"
                                onClick={() => {
                                  setHistoryStateFilter('todos');
                                  setHistoryStudentFilter('todos');
                                  setHistoryQuery('');
                                  setHistoryDateFrom('');
                                  setHistoryDateTo('');
                                }}
                                className="px-2.5 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 text-[11px] font-bold flex items-center gap-1 whitespace-nowrap cursor-pointer"
                              >
                                <RotateCcw className="w-3 h-3" />
                                <span>Limpar</span>
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 pt-2 border-t border-[#eee0d6] text-xs">
                          <div>
                            <label
                              htmlFor="history-student-select"
                              className="font-bold text-[#5c3f42] block mb-1 text-[11px]"
                            >
                              Filtrar por Aluno
                            </label>
                            <select
                              id="history-student-select"
                              value={historyStudentFilter}
                              onChange={(e) => setHistoryStudentFilter(e.target.value)}
                              className="w-full min-h-[38px] px-3 py-1.5 rounded-xl border border-[#eee0d6] bg-[#fff8f5] text-[#211a14] font-semibold focus:outline-none focus:border-[#00a6c0]"
                            >
                              <option value="todos">Todos os alunos ({historyStudentOptions.length})</option>
                              {historyStudentOptions.map((studentName) => (
                                <option key={studentName} value={studentName}>
                                  {studentName}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div>
                            <label
                              htmlFor="history-search-input"
                              className="font-bold text-[#5c3f42] block mb-1 text-[11px]"
                            >
                              Pesquisar Aluno, Fatura ou NIF
                            </label>
                            <div className="relative">
                              <Search className="w-3.5 h-3.5 text-[#8c6b6d] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                              <input
                                id="history-search-input"
                                type="text"
                                value={historyQuery}
                                onChange={(e) => setHistoryQuery(e.target.value)}
                                placeholder="Ex: Maria, FE-2026..."
                                className="w-full min-h-[38px] pl-8 pr-3 py-1.5 rounded-xl border border-[#eee0d6] bg-[#fff8f5] text-[#211a14] focus:outline-none focus:border-[#00a6c0]"
                              />
                            </div>
                          </div>

                          <div>
                            <label
                              htmlFor="history-date-from"
                              className="font-bold text-[#5c3f42] block mb-1 text-[11px]"
                            >
                              Data Inicial (De)
                            </label>
                            <input
                              id="history-date-from"
                              type="date"
                              value={historyDateFrom}
                              onChange={(e) => setHistoryDateFrom(e.target.value)}
                              className="w-full min-h-[38px] px-3 py-1.5 rounded-xl border border-[#eee0d6] bg-[#fff8f5] text-[#211a14] tabular-nums focus:outline-none focus:border-[#00a6c0]"
                            />
                          </div>

                          <div>
                            <label
                              htmlFor="history-date-to"
                              className="font-bold text-[#5c3f42] block mb-1 text-[11px]"
                            >
                              Data Final (Até)
                            </label>
                            <input
                              id="history-date-to"
                              type="date"
                              value={historyDateTo}
                              onChange={(e) => setHistoryDateTo(e.target.value)}
                              className="w-full min-h-[38px] px-3 py-1.5 rounded-xl border border-[#eee0d6] bg-[#fff8f5] text-[#211a14] tabular-nums focus:outline-none focus:border-[#00a6c0]"
                            />
                          </div>
                        </div>
                      </div>

                      {/* Tabela do Histórico de Faturas */}
                      <div className="bg-white rounded-2xl border border-[#eee0d6] overflow-hidden">
                        {filteredHistoryInvoices.length === 0 ? (
                          <div className="p-8 text-center space-y-3 text-xs text-[#5c3f42]">
                            <p className="font-bold text-sm text-[#211a14]">
                              Nenhuma fatura encontrada para os critérios selecionados.
                            </p>
                            <p>
                              Ajuste o estado (Pendente, Emitida, Cancelada), o aluno ou o intervalo de datas para visualizar outros registos.
                            </p>
                            <div className="flex items-center justify-center gap-2">
                              {financialRecords.length > 0 ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setHistoryStateFilter('todos');
                                    setHistoryStudentFilter('todos');
                                    setHistoryQuery('');
                                    setHistoryDateFrom('');
                                    setHistoryDateTo('');
                                  }}
                                  className="px-4 py-2 rounded-xl bg-[#211a14] text-white font-bold text-xs cursor-pointer"
                                >
                                  Repor Todos os Filtros
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setAddInvoiceModalOpen(true)}
                                  className="px-4 py-2 rounded-xl bg-[#ed145b] text-white font-bold text-xs cursor-pointer"
                                >
                                  Emitir Primeira Fatura
                                </button>
                              )}
                            </div>
                          </div>
                        ) : (
                          <div className="overflow-x-auto">
                            <table className="w-full text-left text-xs">
                              <thead className="bg-[#fff8f5] border-b border-[#eee0d6] text-[#5c3f42] font-bold uppercase text-[10px] tracking-wider">
                                <tr>
                                  <th className="p-3.5">Emissão & Vencimento</th>
                                  <th className="p-3.5">Fatura / Série</th>
                                  <th className="p-3.5">Aluno & Encarregado</th>
                                  <th className="p-3.5">Descrição & Pagamento</th>
                                  <th className="p-3.5 text-right">Montante</th>
                                  <th className="p-3.5">Estado</th>
                                  <th className="p-3.5 text-right">Ações</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-[#eee0d6]">
                                {filteredHistoryInvoices.map(({ record, historyState, isoDate }) => {
                                  const isValidating = validatingInvoiceId === record.id;
                                  const docCode = getInvoiceDocTypeCode(record.invoice_number);
                                  const docCurrency = record.currency || 'AOA';
                                  const taxRateVal = Number.isFinite(Number(record.tax_rate))
                                    ? Number(record.tax_rate)
                                    : 0;
                                  const taxExemptionVal = record.tax_exemption_code || 'M10';

                                  return (
                                    <tr key={record.id} className="hover:bg-[#fff1e7]/70 transition-colors">
                                      <td className="p-3.5 whitespace-nowrap">
                                        <span className="font-mono font-bold text-[#211a14] tabular-nums block">
                                          {formatIsoDatePt(isoDate)}
                                        </span>
                                        <span className="text-[11px] text-[#5c3f42] tabular-nums">
                                          Venc: {record.due_date}
                                        </span>
                                      </td>

                                      <td className="p-3.5">
                                        <div className="flex items-center gap-1.5">
                                          <span className="font-mono font-bold text-[#211a14] whitespace-nowrap">
                                            {record.invoice_number}
                                          </span>
                                          <span className="text-[10px] font-bold text-[#00a6c0]">
                                            · {docCode}
                                          </span>
                                        </div>
                                        {record.factplus_reference ? (
                                          <span className="text-[10px] font-mono font-semibold text-[#00a6c0] block mt-0.5">
                                            Ref. FactPlus: {record.factplus_reference}
                                          </span>
                                        ) : (
                                          <span className="text-[10px] text-[#8c6b6d] block mt-0.5">
                                            {getInvoiceDocTypeLabel(record.invoice_number)}
                                          </span>
                                        )}
                                      </td>

                                      <td className="p-3.5">
                                        <p className="font-bold text-[#211a14]">{record.student_name}</p>
                                        <p className="text-[11px] text-[#5c3f42]">
                                          {record.class_group} · {record.guardian_name} · NIF {record.nif}
                                        </p>
                                      </td>

                                      <td className="p-3.5">
                                        <p className="font-semibold text-[#211a14]">{record.description}</p>
                                        <p className="text-[11px] text-[#5c3f42]">
                                          {record.payment_method} ·{' '}
                                          {taxRateVal === 0
                                            ? `IVA 0% (${taxExemptionVal})`
                                            : `IVA ${taxRateVal}%`}
                                        </p>
                                      </td>

                                      <td className="p-3.5 text-right font-extrabold text-[#211a14] tabular-nums whitespace-nowrap">
                                        {docCurrency === 'AOA' ? 'Kz' : docCurrency}{' '}
                                        {Number(record.amount || 0).toLocaleString('pt-PT')}
                                      </td>

                                      <td className="p-3.5">
                                        {historyState === 'emitida' ? (
                                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md bg-emerald-100 text-emerald-800 font-bold text-[11px] whitespace-nowrap">
                                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                                            <span>Emitida</span>
                                          </span>
                                        ) : historyState === 'cancelada' ? (
                                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md bg-rose-100 text-rose-800 font-bold text-[11px] whitespace-nowrap">
                                            <Ban className="w-3.5 h-3.5 shrink-0" />
                                            <span>Cancelada</span>
                                          </span>
                                        ) : (
                                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md bg-amber-100 text-amber-800 font-bold text-[11px] whitespace-nowrap">
                                            <Clock className="w-3.5 h-3.5 shrink-0" />
                                            <span>Pendente</span>
                                          </span>
                                        )}
                                        <span className="text-[10px] text-[#5c3f42] block mt-0.5">
                                          {historyState === 'cancelada'
                                            ? record.factplus_message || 'Documento anulado'
                                            : record.paid_date
                                            ? `Pago em ${record.paid_date}`
                                            : record.factplus_status || record.status}
                                        </span>
                                      </td>

                                      <td className="p-3.5 text-right space-x-1.5 whitespace-nowrap">
                                        <button
                                          type="button"
                                          onClick={() => setReceiptModalRecord(record)}
                                          className="px-2.5 py-1 bg-[#faebe1] hover:bg-[#eee0d6] text-[#211a14] rounded-lg font-bold text-[11px] transition-colors inline-flex items-center gap-1 cursor-pointer"
                                        >
                                          <Printer className="w-3 h-3" />
                                          <span>Ver</span>
                                        </button>

                                        {historyState !== 'cancelada' && (
                                          <>
                                            <button
                                              type="button"
                                              disabled={isValidating}
                                              onClick={() => handleValidateFactPlus(record)}
                                              className="px-2.5 py-1 bg-sky-50 hover:bg-sky-100 text-[#00a6c0] rounded-lg font-bold text-[11px] transition-colors inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                                            >
                                              {isValidating ? (
                                                <RefreshCw className="w-3 h-3 animate-spin" />
                                              ) : (
                                                <ShieldCheck className="w-3 h-3" />
                                              )}
                                              <span>FactPlus</span>
                                            </button>

                                            <button
                                              type="button"
                                              onClick={() => {
                                                setCancelInvoiceTarget(record);
                                                setCancelInvoiceReason('');
                                              }}
                                              className="px-2.5 py-1 bg-rose-50 hover:bg-rose-100 text-rose-700 rounded-lg font-bold text-[11px] transition-colors inline-flex items-center gap-1 cursor-pointer"
                                            >
                                              <Ban className="w-3 h-3" />
                                              <span>Cancelar</span>
                                            </button>
                                          </>
                                        )}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* SUB-ABA 3: DESPESAS OPERACIONAIS, FOLHA SALARIAL & CONTAS A PAGAR */}
                  {financeSubTab === 'despesas' && (
                    <div className="space-y-4">
                      {!expensesSchemaReady && (
                        <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-start gap-2.5">
                          <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                          <div>
                            <p className="font-bold">Tabela de despesas pendente de criação no Supabase</p>
                            <p className="text-[11px]">
                              Execute o script SQL atualizado no SQL Editor do Supabase para ativar a gravação permanente de despesas, folha salarial e contas a pagar.
                            </p>
                          </div>
                        </div>
                      )}

                      <div className="bg-white rounded-2xl border border-[#eee0d6] p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="flex items-center gap-2 flex-wrap text-xs">
                          <label htmlFor="exp-cat-filter" className="font-bold text-[#5c3f42]">
                            Categoria:
                          </label>
                          <select
                            id="exp-cat-filter"
                            value={expenseCategoryFilter}
                            onChange={(e) => setExpenseCategoryFilter(e.target.value)}
                            className="px-3 py-1.5 rounded-xl border border-[#eee0d6] bg-[#fff8f5] text-[#211a14] font-semibold"
                          >
                            <option value="todas">Todas as categorias</option>
                            <option value="Folha Salarial & Tias">Folha Salarial & Tias</option>
                            <option value="Alimentação & Cantina">Alimentação & Cantina</option>
                            <option value="Material Pedagógico">Material Pedagógico</option>
                            <option value="Renda, Água & Energia">Renda, Água & Energia</option>
                            <option value="Manutenção & Limpeza">Manutenção & Limpeza</option>
                            <option value="Impostos & Segurança Social">Impostos & Segurança Social</option>
                            <option value="Outros Custos">Outros Custos</option>
                          </select>

                          <div className="flex items-center gap-1">
                            {(['todos', 'Pago', 'Agendado', 'Pendente'] as const).map((st) => (
                              <button
                                key={st}
                                type="button"
                                onClick={() => setExpenseStatusFilter(st)}
                                className={`px-2.5 py-1 rounded-lg font-bold cursor-pointer ${
                                  expenseStatusFilter === st
                                    ? 'bg-[#211a14] text-white'
                                    : 'bg-[#fff8f5] text-[#5c3f42] hover:bg-[#faebe1]'
                                }`}
                              >
                                {st === 'todos' ? 'Todos' : st}
                              </button>
                            ))}
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => setAddExpenseModalOpen(true)}
                          className="px-3.5 py-1.5 rounded-xl bg-[#211a14] text-white font-bold text-xs flex items-center gap-1.5 cursor-pointer self-start sm:self-auto"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>Nova Despesa / Salário</span>
                        </button>
                      </div>

                      <div className="bg-white rounded-2xl border border-[#eee0d6] overflow-hidden shadow-xs">
                        {filteredExpenses.length === 0 ? (
                          <div className="p-8 text-center text-xs text-[#5c3f42] space-y-2">
                            <p className="font-bold text-[#211a14]">Nenhuma despesa operacional registada nesta seleção.</p>
                            <p>Registe vencimentos da equipa, fornecedores de alimentação, energia ou material didático.</p>
                          </div>
                        ) : (
                          <div className="overflow-x-auto">
                            <table className="w-full text-left text-xs">
                              <thead className="bg-[#fff8f5] border-b border-[#eee0d6] text-[#5c3f42] font-bold uppercase text-[10px] tracking-wider">
                                <tr>
                                  <th className="p-3.5">Ref. & Categoria</th>
                                  <th className="p-3.5">Fornecedor / Colaborador</th>
                                  <th className="p-3.5">Descrição</th>
                                  <th className="p-3.5">Data & Método</th>
                                  <th className="p-3.5 text-right">Montante (Kz)</th>
                                  <th className="p-3.5">Estado</th>
                                  <th className="p-3.5 text-right">Ações</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-[#eee0d6]">
                                {filteredExpenses.map((exp) => (
                                  <tr key={exp.id} className="hover:bg-[#fff1e7]/70 transition-colors">
                                    <td className="p-3.5">
                                      <span className="font-mono font-bold text-[#211a14] block">{exp.reference_code}</span>
                                      <span className="text-[11px] text-[#00a6c0] font-semibold">{exp.category}</span>
                                    </td>
                                    <td className="p-3.5">
                                      <span className="font-bold text-[#211a14] block">{exp.supplier_name}</span>
                                      {exp.supplier_nif && (
                                        <span className="text-[10px] font-mono text-[#8c6b6d]">NIF: {exp.supplier_nif}</span>
                                      )}
                                    </td>
                                    <td className="p-3.5 text-[#5c3f42]">
                                      <span className="font-semibold text-[#211a14] block">{exp.description}</span>
                                      {exp.notes && <span className="text-[10px] text-[#8c6b6d]">{exp.notes}</span>}
                                    </td>
                                    <td className="p-3.5 text-[#5c3f42]">
                                      <span className="block font-semibold">{exp.expense_date}</span>
                                      <span className="text-[10px] text-[#8c6b6d]">{exp.payment_method}</span>
                                    </td>
                                    <td className="p-3.5 text-right font-extrabold text-[#211a14] tabular-nums">
                                      Kz {Number(exp.amount).toLocaleString('pt-PT')}
                                    </td>
                                    <td className="p-3.5">
                                      <span
                                        className={`px-2.5 py-0.5 rounded-md font-bold text-[10px] inline-block ${
                                          exp.status === 'Pago'
                                            ? 'bg-emerald-100 text-emerald-800'
                                            : exp.status === 'Agendado'
                                            ? 'bg-sky-100 text-sky-900'
                                            : 'bg-amber-100 text-amber-800'
                                        }`}
                                      >
                                        {exp.status}
                                      </span>
                                    </td>
                                    <td className="p-3.5 text-right space-x-1.5 whitespace-nowrap">
                                      {exp.status !== 'Pago' ? (
                                        <button
                                          type="button"
                                          onClick={() => handleToggleExpenseStatus(exp, 'Pago')}
                                          className="px-2.5 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 rounded-lg font-bold text-[11px] cursor-pointer"
                                        >
                                          Marcar Pago
                                        </button>
                                      ) : (
                                        <button
                                          type="button"
                                          onClick={() => handleToggleExpenseStatus(exp, 'Pendente')}
                                          className="px-2.5 py-1 bg-amber-50 hover:bg-amber-100 text-amber-800 rounded-lg font-bold text-[11px] cursor-pointer"
                                        >
                                          Reabrir
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() => handleDeleteExpense(exp)}
                                        className="p-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 rounded-lg inline-flex items-center cursor-pointer"
                                        title="Remover despesa"
                                        aria-label="Remover despesa"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* SUB-ABA 4: COBRANÇA & INADIMPLÊNCIA */}
                  {financeSubTab === 'inadimplencia' && (
                    <div className="bg-white rounded-2xl border border-[#eee0d6] overflow-hidden shadow-xs">
                      <div className="p-4 bg-[#fff8f5] border-b border-[#eee0d6] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div>
                          <h4 className="font-bold text-sm text-[#211a14]">
                            Lista Prioritária de Cobrança ({collectionsQueue.length})
                          </h4>
                          <p className="text-[11px] text-[#5c3f42]">
                            Propinas por liquidar ordenadas por antiguidade de vencimento
                          </p>
                        </div>
                        <span className="text-xs font-extrabold text-amber-800 tabular-nums">
                          Total em aberto: Kz {metrics.totalPending.toLocaleString('pt-PT')}
                        </span>
                      </div>

                      {collectionsQueue.length === 0 ? (
                        <div className="p-8 text-center text-xs text-emerald-700 font-bold">
                          Nenhuma fatura em atraso ou pendente! Todas as mensalidades estão liquidadas.
                        </div>
                      ) : (
                        <div className="overflow-x-auto">
                          <table className="w-full text-left text-xs">
                            <thead className="bg-[#fff8f5] border-b border-[#eee0d6] text-[#5c3f42] font-bold uppercase text-[10px]">
                              <tr>
                                <th className="p-3.5">Fatura</th>
                                <th className="p-3.5">Criança & Encarregado</th>
                                <th className="p-3.5">Descrição</th>
                                <th className="p-3.5">Vencimento / Atraso</th>
                                <th className="p-3.5 text-right">Valor (Kz)</th>
                                <th className="p-3.5 text-right">Ações</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-[#eee0d6]">
                              {collectionsQueue.map(({ record, daysOverdue }) => (
                                <tr key={record.id} className="hover:bg-[#fff1e7]/70">
                                  <td className="p-3.5 font-mono font-bold text-[#211a14]">
                                    {record.invoice_number}
                                  </td>
                                  <td className="p-3.5">
                                    <span className="font-bold text-[#211a14] block">{record.student_name}</span>
                                    <span className="text-[11px] text-[#5c3f42]">
                                      {record.guardian_name} · NIF {record.nif}
                                    </span>
                                  </td>
                                  <td className="p-3.5 text-[#5c3f42]">{record.description}</td>
                                  <td className="p-3.5">
                                    <span className="block font-semibold text-[#211a14]">{record.due_date}</span>
                                    {daysOverdue > 0 ? (
                                      <span className="text-[10px] font-bold text-rose-700">
                                        Em atraso há {daysOverdue} dia(s)
                                      </span>
                                    ) : (
                                      <span className="text-[10px] font-semibold text-emerald-700">
                                        Dentro do prazo
                                      </span>
                                    )}
                                  </td>
                                  <td className="p-3.5 text-right font-extrabold text-[#211a14] tabular-nums">
                                    Kz {Number(record.amount).toLocaleString('pt-PT')}
                                  </td>
                                  <td className="p-3.5 text-right space-x-1.5 whitespace-nowrap">
                                    {record.status === 'Pendente' && (
                                      <button
                                        type="button"
                                        onClick={() => handleSendInvoiceReminder(record)}
                                        className="px-2.5 py-1 bg-amber-50 hover:bg-amber-100 text-amber-800 rounded-lg font-bold text-[11px] cursor-pointer"
                                      >
                                        Enviar Aviso
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => handleMarkInvoicePaid(record)}
                                      className="px-2.5 py-1 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 rounded-lg font-bold text-[11px] cursor-pointer"
                                    >
                                      Liquidar
                                    </button>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* SECÇÃO 4: RECURSOS HUMANOS & UTILIZADORES */}
              {activeSection === 'hr' && (
                <div className="space-y-4 animate-in fade-in duration-150">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <h3 className="text-base font-bold font-['Quicksand'] text-[#211a14]">
                        Equipa, Educadoras (Tias) & Encarregados (RBAC)
                      </h3>
                      <p className="text-xs text-[#5c3f42]">
                        {staffList.length} utilizadores registados no Supabase • Educadoras recebem automaticamente o prefixo "Tia"
                      </p>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={openExcelImportModal}
                        className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-white border border-[#eee0d6] text-[#211a14] font-bold text-xs shadow-xs hover:bg-[#faebe1] transition-colors flex items-center gap-1.5 cursor-pointer"
                      >
                        <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
                        <span>Importar Excel</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setAddStaffModalOpen(true)}
                        className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-[#ed145b] text-white font-bold text-xs shadow-sm hover:bg-pink-600 transition-colors flex items-center gap-1.5 cursor-pointer"
                      >
                        <Plus className="w-4 h-4" />
                        <span>Cadastrar Utilizador</span>
                      </button>
                    </div>
                  </div>

                  {defaultStaffPassword && (
                    <div className="bg-white rounded-2xl border border-[#eee0d6] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs">
                      <div className="flex items-start gap-3">
                        <div className="w-9 h-9 rounded-xl bg-amber-100 text-amber-800 flex items-center justify-center shrink-0 mt-0.5">
                          <KeyRound className="w-4 h-4" />
                        </div>
                        <div className="text-xs space-y-0.5">
                          <p className="font-bold text-[#211a14]">
                            Palavra-passe Padrão de 1.º Acesso
                          </p>
                          <p className="text-[#5c3f42]">
                            Esta palavra-passe provisória só permite entrar pela primeira vez para atualizar para uma nova senha pessoal.
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0 flex-wrap">
                        <span className="px-3 py-1.5 rounded-xl bg-[#fff8f5] border border-[#eee0d6] font-mono text-xs font-extrabold text-[#211a14] select-all">
                          {defaultStaffPassword}
                        </span>
                        <button
                          type="button"
                          onClick={handleCopyDefaultPassword}
                          className="px-2.5 py-1.5 rounded-xl bg-[#faebe1] hover:bg-[#eee0d6] text-[#5c3f42] font-bold text-xs inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Copy className="w-3.5 h-3.5" />
                          <span>Copiar</span>
                        </button>
                        {!defaultPasswordLockedByEnv && (
                          <button
                            type="button"
                            disabled={rotatingDefaultPassword}
                            onClick={handleRotateDefaultPassword}
                            className="px-2.5 py-1.5 rounded-xl bg-sky-50 hover:bg-sky-100 text-[#00a6c0] font-bold text-xs inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                          >
                            <RefreshCw className={`w-3.5 h-3.5 ${rotatingDefaultPassword ? 'animate-spin' : ''}`} />
                            <span>Gerar Nova</span>
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  <div className="bg-white rounded-2xl border border-[#eee0d6] overflow-hidden shadow-xs">
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-[#fff8f5] border-b border-[#eee0d6] text-[#5c3f42] font-bold uppercase text-[10px] tracking-wider">
                          <tr>
                            <th className="p-3.5">Utilizador</th>
                            <th className="p-3.5">Departamento & Função</th>
                            <th className="p-3.5">Nível de Acesso (RBAC)</th>
                            <th className="p-3.5">Último Acesso</th>
                            <th className="p-3.5 text-right">Estado</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#eee0d6]">
                          {filteredStaff.map((staff) => (
                            <tr key={staff.id} className="hover:bg-[#fff1e7]/70 transition-colors">
                              <td className="p-3.5">
                                <p className="font-bold text-[#211a14]">
                                  {staff.role === 'educador' ? formatEducatorName(staff.name) : staff.name}
                                </p>
                                {staff.email.endsWith('@pendente.local') ? (
                                  <span className="text-[10px] text-amber-700 font-semibold block">
                                    Sem e-mail (cadastro incompleto)
                                  </span>
                                ) : (
                                  <span className="text-[10px] text-[#5c3f42] block">{staff.email}</span>
                                )}
                                {staff.phone && (
                                  <span className="inline-flex items-center gap-1 text-[10px] text-emerald-800 font-semibold mt-0.5">
                                    <Phone className="w-2.5 h-2.5" />
                                    {staff.phone}
                                  </span>
                                )}
                              </td>
                              <td className="p-3.5">
                                <span className="font-semibold text-[#211a14] block">{staff.title}</span>
                                <span className="text-[10px] text-[#5c3f42]">{staff.department}</span>
                                {staff.role === 'pais' && staff.guardian_relationship && (
                                  <span className="inline-block mt-0.5 px-2 py-0.5 rounded bg-amber-50 text-amber-900 border border-amber-200 font-bold text-[10px]">
                                    Relação: {staff.guardian_relationship}
                                  </span>
                                )}
                              </td>
                              <td className="p-3.5">
                                <span
                                  className={`px-2 py-0.5 rounded font-bold text-[10px] inline-block ${
                                    staff.role === 'admin' &&
                                    `${staff.access_level} ${staff.department}`.toLowerCase().includes('pedag')
                                      ? 'bg-cyan-100 text-cyan-800'
                                      : staff.role === 'admin'
                                      ? 'bg-purple-100 text-purple-800'
                                      : staff.role === 'educador'
                                      ? 'bg-sky-100 text-sky-800'
                                      : 'bg-amber-100 text-amber-800'
                                  }`}
                                >
                                  {staff.access_level}
                                </span>
                              </td>
                              <td className="p-3.5">
                                {staff.last_access?.includes('Cadastro incompleto') ? (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 font-bold text-[10px]">
                                    <AlertCircle className="w-3 h-3" />
                                    <span>Dados Incompletos</span>
                                  </span>
                                ) : staff.last_access?.includes('1.º acesso') || staff.last_access?.includes('1.º Acesso') ? (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 font-bold text-[10px]">
                                    <Clock className="w-3 h-3" />
                                    <span>1.º Acesso Pendente</span>
                                  </span>
                                ) : (
                                  <span className="text-[#5c3f42] font-mono text-[11px]">{staff.last_access}</span>
                                )}
                              </td>
                              <td className="p-3.5 text-right">
                                <div className="inline-flex items-center justify-end gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => handleOpenEditStaff(staff)}
                                    className="px-2.5 py-1 rounded-lg font-bold text-[11px] transition-colors inline-flex items-center gap-1 cursor-pointer bg-sky-50 text-[#00a6c0] hover:bg-sky-100"
                                  >
                                    <Pencil className="w-3 h-3" />
                                    <span>Editar</span>
                                  </button>

                                  {staff.id !== currentUser.id && (
                                    <button
                                      type="button"
                                      onClick={() => handleToggleStaffAccess(staff)}
                                      className={`px-2.5 py-1 rounded-lg font-bold text-[11px] transition-colors inline-flex items-center gap-1 cursor-pointer ${
                                        staff.status === 'Ativo'
                                          ? 'bg-red-50 text-red-700 hover:bg-red-100'
                                          : 'bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                                      }`}
                                    >
                                      {staff.status === 'Ativo' ? (
                                        <>
                                          <UserX className="w-3.5 h-3.5" />
                                          <span>Revogar</span>
                                        </>
                                      ) : (
                                        <>
                                          <UserCheck className="w-3.5 h-3.5" />
                                          <span>Reativar</span>
                                        </>
                                      )}
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}

              {/* SECÇÃO 5: COMUNICAÇÃO, VISITAS & PORTARIA */}
              {activeSection === 'comms' && (
                <div className="space-y-6 animate-in fade-in duration-150">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <h3 className="text-base font-bold font-['Quicksand'] text-[#211a14]">
                        Circulares, Visitas Agendadas & Portaria
                      </h3>
                      <p className="text-xs text-[#5c3f42]">
                        {announcementsList.length} circulares • {appointmentsList.length} visitas • {pickupAuthorizations.length} autorizações de saída
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => setCommsModalOpen(true)}
                      className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-[#ed145b] text-white font-bold text-xs shadow-sm hover:bg-pink-600 transition-colors flex items-center gap-1.5 cursor-pointer"
                    >
                      <Send className="w-4 h-4" />
                      <span>Nova Circular Multicanal</span>
                    </button>
                  </div>

                  {/* Circulares */}
                  <div className="space-y-3">
                    <h4 className="text-xs font-extrabold uppercase tracking-wider text-[#8c6b6d]">
                      Circulares Oficiais
                    </h4>
                    {announcementsList.length === 0 ? (
                      <div className="bg-white p-6 rounded-2xl border border-[#eee0d6] text-xs text-[#5c3f42]">
                        Nenhuma circular publicada ainda.
                      </div>
                    ) : (
                      announcementsList.map((ann) => (
                        <div key={ann.id} className="bg-white p-5 rounded-2xl border border-[#eee0d6] shadow-xs space-y-2.5">
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                            <h5 className="font-bold text-sm font-['Quicksand'] text-[#211a14]">{ann.title}</h5>
                            <span className="text-xs text-[#8c6b6d]">
                              {new Date(ann.created_at).toLocaleDateString('pt-PT')}
                            </span>
                          </div>
                          <p className="text-xs text-[#5c3f42] whitespace-pre-line">{ann.content}</p>
                          {ann.attachment_name && (
                            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#fff8f5] border border-[#eee0d6] px-3 py-2 text-xs">
                              <div className="flex items-center gap-2 min-w-0">
                                <Paperclip className="w-3.5 h-3.5 text-[#ed145b] shrink-0" />
                                <span className="font-bold text-[#211a14] truncate">{ann.attachment_name}</span>
                                {typeof ann.attachment_size === 'number' && ann.attachment_size > 0 && (
                                  <span className="text-[11px] text-[#8c6b6d] shrink-0">
                                    ({Math.max(1, Math.round(ann.attachment_size / 1024))} KB)
                                  </span>
                                )}
                              </div>
                              <button
                                type="button"
                                disabled={downloadingAnnId === ann.id}
                                onClick={() => handleDownloadAnnouncementAttachment(ann)}
                                className="px-2.5 py-1 rounded-lg bg-white border border-[#eee0d6] hover:bg-[#faebe1] text-[#ed145b] font-bold text-[11px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                              >
                                <Download className="w-3 h-3" />
                                <span>{downloadingAnnId === ann.id ? 'A descarregar...' : 'Descarregar Documento'}</span>
                              </button>
                            </div>
                          )}
                          <div className="flex flex-wrap items-center gap-2">
                            {(ann.channels || []).map((ch, idx) => (
                              <span key={idx} className="px-2 py-0.5 rounded-md bg-[#faebe1] text-[#5c3f42] text-[10px] font-bold">
                                {ch}
                              </span>
                            ))}
                            <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md">
                              Público: {ann.target}
                            </span>
                          </div>
                        </div>
                      ))
                    )}
                  </div>

                  {/* Visitas Agendadas */}
                  <div className="bg-white p-5 rounded-2xl border border-[#eee0d6] shadow-xs space-y-3">
                    <h4 className="text-sm font-bold font-['Quicksand'] text-[#211a14] flex items-center gap-2">
                      <Calendar className="w-4 h-4 text-[#ed145b]" />
                      <span>Visitas Agendadas pelo Website</span>
                    </h4>
                    {appointmentsList.length === 0 ? (
                      <p className="text-xs text-[#5c3f42]">Ainda não existem visitas agendadas.</p>
                    ) : (
                      <div className="divide-y divide-[#eee0d6] text-xs">
                        {appointmentsList.map((apt) => (
                          <div key={apt.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                            <div>
                              <p className="font-bold text-[#211a14]">
                                {apt.parent_name} • Criança: {apt.child_name}
                              </p>
                              <p className="text-[#5c3f42] text-[11px]">
                                {apt.age_group} ({apt.shift}) • {apt.visit_date} às {apt.visit_time} • {apt.whatsapp}
                              </p>
                            </div>
                            <select
                              value={apt.status}
                              onChange={(e) =>
                                handleAppointmentStatusChange(
                                  apt.id,
                                  e.target.value as 'Agendada' | 'Confirmada' | 'Realizada' | 'Cancelada'
                                )
                              }
                              className="px-2.5 py-1.5 rounded-lg border border-[#eee0d6] bg-[#fff8f5] font-bold text-xs"
                            >
                              <option value="Agendada">Agendada</option>
                              <option value="Confirmada">Confirmada</option>
                              <option value="Realizada">Realizada</option>
                              <option value="Cancelada">Cancelada</option>
                            </select>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Autorizações de Retirada */}
                  <div className="bg-white p-5 rounded-2xl border border-[#eee0d6] shadow-xs space-y-3">
                    <h4 className="text-sm font-bold font-['Quicksand'] text-[#211a14]">
                      Autorizações de Retirada (Portaria)
                    </h4>
                    {pickupAuthorizations.length === 0 ? (
                      <p className="text-xs text-[#5c3f42]">Nenhuma autorização de retirada submetida pelos encarregados.</p>
                    ) : (
                      <div className="divide-y divide-[#eee0d6] text-xs">
                        {pickupAuthorizations.map((auth) => (
                          <div key={auth.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                            <div>
                              <p className="font-bold text-[#211a14]">
                                {auth.person_name} ({auth.relationship})
                              </p>
                              <p className="text-[#5c3f42] text-[11px]">
                                Doc: {auth.document_id} • {auth.auth_date} ({auth.time_limit})
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                handleAuthorizationStatusChange(
                                  auth.id,
                                  auth.status === 'Aprovado' ? 'Pendente' : 'Aprovado'
                                )
                              }
                              className={`px-3 py-1 rounded-lg font-bold text-xs cursor-pointer ${
                                auth.status === 'Aprovado'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-amber-100 text-amber-800 hover:bg-emerald-100 hover:text-emerald-800'
                              }`}
                            >
                              {auth.status}
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* SECÇÃO 6: CONFIGURAÇÕES & RGPD */}
              {activeSection === 'settings' && (
                <div className="space-y-4 animate-in fade-in duration-150">
                  <h3 className="text-base font-bold font-['Quicksand'] text-[#211a14]">
                    Configurações da Instituição, Conformidade RGPD & Acessibilidade
                  </h3>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="bg-white p-5 rounded-2xl border border-[#eee0d6] space-y-3">
                      <h4 className="font-bold text-sm text-[#211a14] flex items-center gap-2">
                        <ShieldCheck className="w-4 h-4 text-emerald-600" />
                        <span>Conformidade com o RGPD</span>
                      </h4>
                      <p className="text-xs text-[#5c3f42] leading-relaxed">
                        Os dados pessoais das crianças, registos de assiduidade e observações das Educadoras (Tias) são protegidos por controlo de acesso por perfil (RBAC) e armazenados com encriptação no Supabase.
                      </p>
                    </div>

                    <div className="bg-white p-5 rounded-2xl border border-[#eee0d6] space-y-3">
                      <h4 className="font-bold text-sm text-[#211a14] flex items-center gap-2">
                        <SlidersHorizontal className="w-4 h-4 text-[#00a6c0]" />
                        <span>Padrões de Acessibilidade WCAG 2.1 AA</span>
                      </h4>
                      <p className="text-xs text-[#5c3f42] leading-relaxed">
                        Interface com contraste cromático elevado, foco visível de teclado e áreas tácteis confortáveis em todos os ecrãs.
                      </p>
                    </div>
                  </div>

                  {/* Administração da Base de Dados · Zerar Dados */}
                  <div className="bg-white p-5 rounded-2xl border border-rose-200 shadow-xs space-y-4">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="space-y-1">
                        <h4 className="font-bold text-sm text-rose-900 flex items-center gap-2">
                          <Trash2 className="w-4 h-4 text-rose-600" />
                          <span>Administração do Banco de Dados · Zerar Dados</span>
                        </h4>
                        <p className="text-xs text-[#5c3f42] leading-relaxed">
                          Reinicie os registos de teste ou limpe o ambiente para arrancar o ano letivo do zero. Requer confirmação com a sua palavra-passe atual e a palavra-chave <strong>ZERAR</strong>.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setResetDbScope('all_except_self');
                          setResetDbPassword('');
                          setResetDbConfirmText('');
                          setResetDbError(null);
                          setResetDbModalOpen(true);
                        }}
                        className="px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs flex items-center gap-2 shrink-0 cursor-pointer shadow-sm transition-colors"
                      >
                        <Trash2 className="w-4 h-4" />
                        <span>Zerar Banco de Dados</span>
                      </button>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-[11px] text-[#5c3f42]">
                      <div className="p-3 rounded-xl bg-[#fff8f5] border border-[#eee0d6]">
                        <p className="font-bold text-[#211a14]">1. Apenas Dados Operacionais</p>
                        <p className="mt-0.5">Remove crianças, faturas, despesas, chamadas, circulares e visitas; mantém as turmas e todas as contas de utilizadores.</p>
                      </div>
                      <div className="p-3 rounded-xl bg-rose-50/70 border border-rose-200">
                        <p className="font-bold text-rose-950">2. Tudo Exceto a Conta Atual (Recomendado)</p>
                        <p className="mt-0.5">Limpa crianças, turmas, faturas e todos os utilizadores, mantendo apenas a sua conta atual de Direcção Geral ativa.</p>
                      </div>
                      <div className="p-3 rounded-xl bg-stone-50 border border-stone-200">
                        <p className="font-bold text-[#211a14]">3. Limpeza Total</p>
                        <p className="mt-0.5">Apaga 100% de todas as tabelas, incluindo utilizadores, terminando a sessão e voltando à configuração inicial.</p>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
          </div>
        </main>
      </div>

      {/* MODAL: FATURA / RECIBO AGT */}
      {receiptModalRecord && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-60 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <div className="print-receipt-sheet bg-white rounded-3xl max-w-xl w-full p-6 space-y-4 shadow-2xl border border-[#eee0d6]">
            <div className="flex items-start justify-between pb-3 border-b border-[#eee0d6]">
              <div>
                <p className="text-[10px] font-extrabold uppercase tracking-wider text-[#ed145b]">
                  Jardim Escola da Mayelin • NIF 5417208910
                </p>
                <h3 className="font-bold text-base text-[#211a14] font-['Quicksand'] mt-0.5">
                  {getInvoiceDocTypeLabel(receiptModalRecord.invoice_number)} ({receiptModalRecord.invoice_number})
                </h3>
                <p className="text-[11px] text-[#5c3f42]">
                  Luanda, Angola • Secretaria & Tesouraria Escolar
                  {getInvoiceDocTypeCode(receiptModalRecord.invoice_number) === 'FE'
                    ? ' • Série Eletrónica AGT'
                    : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReceiptModalRecord(null)}
                className="p-1 text-[#8c6b6d] hover:text-[#211a14] print-hide cursor-pointer"
                aria-label="Fechar"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-[#fff8f5] p-4 rounded-2xl border border-[#eee0d6] text-xs">
              <div className="space-y-1">
                <span className="text-[10px] font-bold uppercase text-[#8c6b6d] block">Dados do Adquirente (AGT)</span>
                <p className="font-bold text-[#211a14]">{receiptModalRecord.guardian_name}</p>
                <p className="text-[#5c3f42] font-mono">NIF: {receiptModalRecord.nif}</p>
                {(receiptModalRecord.client_address || receiptModalRecord.client_city) && (
                  <p className="text-[#5c3f42]">
                    {receiptModalRecord.client_address || 'Luanda, Angola'}
                    {receiptModalRecord.client_city ? ` • ${receiptModalRecord.client_city}` : ''}
                  </p>
                )}
                <p className="text-[#5c3f42]">
                  Educando: <strong className="text-[#211a14]">{receiptModalRecord.student_name}</strong> ({receiptModalRecord.class_group})
                </p>
              </div>

              <div className="space-y-1 sm:text-right">
                <span className="text-[10px] font-bold uppercase text-[#8c6b6d] block">Detalhes Fiscais</span>
                <p className="text-[#5c3f42]">
                  Vencimento: <strong className="text-[#211a14]">{receiptModalRecord.due_date}</strong>
                </p>
                <p className="text-[#5c3f42]">
                  Método: <strong className="text-[#211a14]">{receiptModalRecord.payment_method}</strong>
                </p>
                {receiptModalRecord.paid_date && (
                  <p className="text-emerald-700 font-bold">Liquidado em: {receiptModalRecord.paid_date}</p>
                )}
                {receiptModalRecord.factplus_reference && (
                  <p className="text-[#00a6c0] font-mono font-bold">
                    Ref. FactPlus (AGT): {receiptModalRecord.factplus_reference}
                  </p>
                )}
                {receiptModalRecord.factplus_status && (
                  <p className="text-[#5c3f42] font-semibold">
                    Estado FactPlus: {receiptModalRecord.factplus_status}
                  </p>
                )}
              </div>
            </div>

            <div className="rounded-2xl border border-[#eee0d6] overflow-hidden text-xs">
              <table className="w-full text-left">
                <thead className="bg-[#faebe1]/70 text-[#5c3f42] text-[10px] uppercase font-bold">
                  <tr>
                    <th className="p-3">Descrição do Serviço</th>
                    <th className="p-3 text-center">Qtd</th>
                    <th className="p-3 text-center">IVA</th>
                    <th className="p-3 text-right">
                      Total ({receiptModalRecord.currency || 'Kz'})
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-t border-[#eee0d6]">
                    <td className="p-3 font-semibold text-[#211a14]">
                      <span>{receiptModalRecord.description}</span>
                      {receiptModalRecord.item_code && (
                        <span className="block text-[10px] font-mono text-[#8c6b6d]">
                          Cód: {receiptModalRecord.item_code}
                        </span>
                      )}
                    </td>
                    <td className="p-3 text-center text-[#5c3f42]">
                      {Number(receiptModalRecord.quantity || 1)}
                    </td>
                    <td className="p-3 text-center text-[#5c3f42]">
                      {Number(receiptModalRecord.tax_rate || 0) === 0
                        ? `Isento (${receiptModalRecord.tax_exemption_code || 'M10'})`
                        : `${Number(receiptModalRecord.tax_rate)}%`}
                    </td>
                    <td className="p-3 text-right font-bold text-[#211a14] tabular-nums">
                      {receiptModalRecord.currency && receiptModalRecord.currency !== 'AOA'
                        ? receiptModalRecord.currency
                        : 'Kz'}{' '}
                      {Number(receiptModalRecord.amount).toLocaleString('pt-PT')}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-2 border-t border-[#eee0d6]">
              <div className="text-[11px] text-[#5c3f42] space-y-0.5">
                <p>
                  {Number(receiptModalRecord.tax_rate || 0) === 0
                    ? `Isento de IVA nos termos do CIVA (Código AGT ${receiptModalRecord.tax_exemption_code || 'M10'}).`
                    : `Regime de IVA aplicado à taxa de ${Number(receiptModalRecord.tax_rate)}% (AGT).`}
                </p>
                <p className="font-mono text-[10px]">IBAN Escolar (BAI): AO06.0040.0000.9182.7364.1018.4</p>
              </div>
              <div className="sm:text-right shrink-0">
                <span className="text-[10px] font-bold uppercase text-[#8c6b6d] block">Total Geral</span>
                <span className="text-lg font-extrabold text-emerald-700 tabular-nums">
                  {receiptModalRecord.currency && receiptModalRecord.currency !== 'AOA'
                    ? receiptModalRecord.currency
                    : 'Kz'}{' '}
                  {Number(receiptModalRecord.amount).toLocaleString('pt-PT')}
                </span>
              </div>
            </div>

            {factPlusStatus?.configured && receiptModalRecord.factplus_reference && (
              <div className="p-3 rounded-2xl bg-sky-50/70 border border-sky-200 flex flex-col sm:flex-row sm:items-center gap-2 print-hide text-xs">
                <input
                  type="email"
                  value={receiptSendEmail}
                  onChange={(e) => setReceiptSendEmail(e.target.value)}
                  placeholder="E-mail do encarregado (opcional se já associado)"
                  className="flex-1 px-3 py-2 rounded-xl border border-sky-200 bg-white focus:outline-none focus:border-[#00a6c0]"
                />
                <button
                  type="button"
                  disabled={sendingReceiptEmail}
                  onClick={handleSendReceiptByFactPlus}
                  className="px-3.5 py-2 rounded-xl bg-[#00a6c0] hover:bg-cyan-700 text-white font-bold flex items-center justify-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-60"
                >
                  <Mail className="w-3.5 h-3.5" />
                  <span>{sendingReceiptEmail ? 'A enviar...' : 'Enviar via FactPlus'}</span>
                </button>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2 print-hide">
              <button
                type="button"
                onClick={() => {
                  setReceiptModalRecord(null);
                  setReceiptSendEmail('');
                }}
                className="px-4 py-2 bg-[#faebe1] text-[#5c3f42] rounded-xl text-xs font-bold cursor-pointer"
              >
                Fechar
              </button>
              <button
                type="button"
                onClick={() => {
                  window.print();
                }}
                className="px-4 py-2 bg-[#211a14] text-white rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>Imprimir / Guardar PDF</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: SAF-T (AO) XML REAL */}
      {saftModalOpen && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-60 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-[#eee0d6]">
            <div className="flex items-center justify-between pb-3 border-b border-[#eee0d6]">
              <div className="flex items-center gap-2">
                <FileCode className="w-5 h-5 text-[#ed145b]" />
                <h3 className="font-bold text-sm text-[#211a14] font-['Quicksand']">Exportação SAF-T (AO) XML</h3>
              </div>
              <button type="button" onClick={() => setSaftModalOpen(false)} className="p-1 text-[#8c6b6d] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <p className="text-[#5c3f42]">
                Gera o ficheiro XML no padrão <strong>SAF-T Angola (v1.01_01)</strong> com cabeçalho institucional, tabela de clientes e linhas com isenção M10 (Ensino).
              </p>

              <div>
                <label className="font-bold text-[#5c3f42] block mb-1">Âmbito dos Documentos a Exportar</label>
                <select
                  value={saftScope}
                  onChange={(e) => setSaftScope(e.target.value as 'todas' | 'liquidadas' | 'factplus')}
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-white"
                >
                  <option value="todas">Todas as faturas emitidas ({financialRecords.length})</option>
                  <option value="liquidadas">
                    Apenas faturas liquidadas ({financialRecords.filter((r) => r.status === 'Liquidado').length})
                  </option>
                  <option value="factplus">
                    Apenas certificadas / validadas na FactPlus ({certifiedInvoicesCount})
                  </option>
                </select>
              </div>

              <div className="bg-[#fff8f5] rounded-2xl border border-[#eee0d6] p-3.5 space-y-1">
                <div className="flex justify-between">
                  <span className="text-[#5c3f42]">Documentos selecionados:</span>
                  <strong className="text-[#211a14]">{saftFilteredRecords.length}</strong>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#5c3f42]">Volume total:</span>
                  <strong className="text-[#211a14]">
                    Kz {saftFilteredRecords.reduce((s, r) => s + Number(r.amount || 0), 0).toLocaleString('pt-PT')}
                  </strong>
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setSaftModalOpen(false)}
                className="px-4 py-2 bg-[#faebe1] text-[#5c3f42] rounded-xl text-xs font-bold cursor-pointer"
              >
                Fechar
              </button>
              <button
                type="button"
                disabled={saftFilteredRecords.length === 0}
                onClick={() => {
                  const xml = buildSaftAoXml(saftFilteredRecords);
                  const monthTag = new Date().toISOString().slice(0, 7);
                  downloadXmlFile(`SAFT_AO_Mayelin_${monthTag}.xml`, xml);
                  showToast(`Ficheiro SAF-T (AO) com ${saftFilteredRecords.length} fatura(s) descarregado.`);
                  setSaftModalOpen(false);
                }}
                className="px-4 py-2 bg-[#ed145b] text-white rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Descarregar XML</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: NOVA TURMA */}
      {addClassModalOpen && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-60 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-[#eee0d6]">
            <div className="flex items-center justify-between pb-3 border-b border-[#eee0d6]">
              <h3 className="font-bold text-sm text-[#211a14] font-['Quicksand']">Criar Nova Turma</h3>
              <button type="button" onClick={() => setAddClassModalOpen(false)} className="p-1 text-[#8c6b6d]">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateClassroom} className="space-y-3 text-xs">
              <div>
                <label className="font-bold text-[#5c3f42] block mb-1">Nome da Turma *</label>
                <input
                  type="text"
                  required
                  value={className}
                  onChange={(e) => setClassName(e.target.value)}
                  placeholder="Ex: Berçário Ninho de Afeto"
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6] focus:outline-none focus:border-[#ed145b]"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Ciclo</label>
                  <select
                    value={classCycle}
                    onChange={(e) => setClassCycle(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-white"
                  >
                    <option>Berçário (4 meses a 1 ano)</option>
                    <option>Maternal I & II (1 a 3 anos)</option>
                    <option>Pré-Escolar & Jardim de Infância (4 a 5 anos)</option>
                  </select>
                </div>
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Lotação Máxima</label>
                  <input
                    type="number"
                    min={1}
                    value={classCapacity}
                    onChange={(e) => setClassCapacity(Number(e.target.value))}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                  />
                </div>
              </div>
              <div>
                <label className="font-bold text-[#5c3f42] block mb-1">Educadora Titular (Tia) *</label>
                <input
                  type="text"
                  required
                  value={classLeadTeacher}
                  onChange={(e) => setClassLeadTeacher(e.target.value)}
                  placeholder="Ex: Clara Marques (prefixo Tia automático)"
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                />
                {classLeadTeacher.trim() && (
                  <p className="text-[11px] text-[#ed145b] font-bold mt-1">
                    Será registada como: {formatEducatorName(classLeadTeacher)}
                  </p>
                )}
              </div>
              <div>
                <label className="font-bold text-[#5c3f42] block mb-1">Sala / Pavilhão</label>
                <input
                  type="text"
                  value={classRoom}
                  onChange={(e) => setClassRoom(e.target.value)}
                  placeholder="Ex: Ala dos Bebés - Sala 01"
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setAddClassModalOpen(false)} className="px-4 py-2 bg-[#faebe1] text-[#5c3f42] rounded-xl font-bold">
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 bg-[#ed145b] text-white rounded-xl font-bold hover:bg-pink-600 cursor-pointer disabled:opacity-60"
                >
                  {submitting ? 'A guardar...' : 'Registar Turma'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: MATRICULAR CRIANÇA */}
      {addStudentModalOpen && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-60 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-[#eee0d6]">
            <div className="flex items-center justify-between pb-3 border-b border-[#eee0d6]">
              <h3 className="font-bold text-sm text-[#211a14] font-['Quicksand']">Matricular Criança no Supabase</h3>
              <button type="button" onClick={() => setAddStudentModalOpen(false)} className="p-1 text-[#8c6b6d]">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateStudent} className="space-y-3 text-xs">
              <div>
                <label className="font-bold text-[#5c3f42] block mb-1">Nome da Criança *</label>
                <input
                  type="text"
                  required
                  value={studentName}
                  onChange={(e) => setStudentName(e.target.value)}
                  placeholder="Ex: Lucas Oliveira"
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Turma (Opcional)</label>
                  {classesList.length > 0 ? (
                    <select
                      value={studentClassroom}
                      onChange={(e) => setStudentClassroom(e.target.value)}
                      className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-white"
                    >
                      <option value="">A definir</option>
                      {groupedAllClassrooms.map((group) => (
                        <optgroup key={group.label} label={group.label}>
                          {group.items.map((c) => (
                            <option key={c.id} value={c.name}>
                              {c.name}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      value={studentClassroom}
                      onChange={(e) => setStudentClassroom(e.target.value)}
                      placeholder="Ex: Maternal I (ou vazio)"
                      className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                    />
                  )}
                </div>
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Idade (Opcional)</label>
                  <input
                    type="text"
                    value={studentAge}
                    onChange={(e) => setStudentAge(e.target.value)}
                    placeholder="Ex: 2 anos e 4 meses"
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Nome do Encarregado (Opcional)</label>
                  <input
                    type="text"
                    value={studentResponsible}
                    onChange={(e) => setStudentResponsible(e.target.value)}
                    placeholder="Opcional (padrão: A definir)"
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                  />
                </div>
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Tipo de Relação (Opcional)</label>
                  <select
                    value={studentGuardianRelationship}
                    onChange={(e) => setStudentGuardianRelationship(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-white"
                  >
                    <option value="">A definir</option>
                    {GUARDIAN_RELATIONSHIP_OPTIONS.map((rel) => (
                      <option key={rel} value={rel}>
                        {rel}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Telefone / WhatsApp Encarregado</label>
                  <input
                    type="tel"
                    value={studentGuardianPhone}
                    onChange={(e) => setStudentGuardianPhone(e.target.value)}
                    placeholder="+244 9xx xxx xxx"
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                  />
                </div>
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">E-mail do Encarregado (Opcional)</label>
                  <input
                    type="email"
                    value={studentGuardianEmail}
                    onChange={(e) => setStudentGuardianEmail(e.target.value)}
                    placeholder="pais@exemplo.com"
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                  />
                </div>
              </div>
              <div>
                <label className="font-bold text-[#5c3f42] block mb-1">Alergias (separadas por vírgula, se houver)</label>
                <input
                  type="text"
                  value={studentAllergies}
                  onChange={(e) => setStudentAllergies(e.target.value)}
                  placeholder="Ex: Intolerância à lactose"
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setAddStudentModalOpen(false)} className="px-4 py-2 bg-[#faebe1] text-[#5c3f42] rounded-xl font-bold">
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 bg-[#fd9924] text-white rounded-xl font-bold hover:bg-amber-600 cursor-pointer disabled:opacity-60"
                >
                  {submitting ? 'A matricular...' : 'Confirmar Matrícula'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: EDITAR CRIANÇA & ENCARREGADO */}
      {editStudentTarget && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-60 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-[#eee0d6]">
            <div className="flex items-center justify-between pb-3 border-b border-[#eee0d6]">
              <h3 className="font-bold text-sm text-[#211a14] font-['Quicksand']">
                Editar Criança & Relação do Encarregado
              </h3>
              <button
                type="button"
                onClick={() => setEditStudentTarget(null)}
                className="p-1 text-[#8c6b6d] cursor-pointer"
                aria-label="Fechar modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleUpdateStudent} className="space-y-3 text-xs">
              <div>
                <label className="font-bold text-[#5c3f42] block mb-1">Nome da Criança *</label>
                <input
                  type="text"
                  required
                  value={editStudentName}
                  onChange={(e) => setEditStudentName(e.target.value)}
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Turma</label>
                  <select
                    value={editStudentClassroom}
                    onChange={(e) => setEditStudentClassroom(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-white"
                  >
                    <option value="">A definir</option>
                    {groupedAllClassrooms.map((group) => (
                      <optgroup key={group.label} label={group.label}>
                        {group.items.map((c) => (
                          <option key={c.id} value={c.name}>
                            {c.name}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Idade</label>
                  <input
                    type="text"
                    value={editStudentAge}
                    onChange={(e) => setEditStudentAge(e.target.value)}
                    placeholder="Opcional"
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Nome do Encarregado</label>
                  <input
                    type="text"
                    value={editStudentResponsible}
                    onChange={(e) => setEditStudentResponsible(e.target.value)}
                    placeholder="A definir"
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                  />
                </div>
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Tipo de Relação</label>
                  <select
                    value={editStudentGuardianRelationship}
                    onChange={(e) => setEditStudentGuardianRelationship(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-white"
                  >
                    <option value="">A definir</option>
                    {GUARDIAN_RELATIONSHIP_OPTIONS.map((rel) => (
                      <option key={rel} value={rel}>
                        {rel}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Telefone / WhatsApp Encarregado</label>
                  <input
                    type="tel"
                    value={editStudentGuardianPhone}
                    onChange={(e) => setEditStudentGuardianPhone(e.target.value)}
                    placeholder="+244 9xx xxx xxx"
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                  />
                </div>
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">E-mail do Encarregado (Opcional)</label>
                  <input
                    type="email"
                    value={editStudentGuardianEmail}
                    onChange={(e) => setEditStudentGuardianEmail(e.target.value)}
                    placeholder="pais@exemplo.com"
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                  />
                </div>
              </div>
              <div>
                <label className="font-bold text-[#5c3f42] block mb-1">Alergias (separadas por vírgula)</label>
                <input
                  type="text"
                  value={editStudentAllergies}
                  onChange={(e) => setEditStudentAllergies(e.target.value)}
                  placeholder="Ex: Lactose"
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditStudentTarget(null)}
                  className="px-4 py-2 bg-[#faebe1] text-[#5c3f42] rounded-xl font-bold cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 bg-[#00a6c0] text-white rounded-xl font-bold hover:bg-sky-700 cursor-pointer disabled:opacity-60"
                >
                  {submitting ? 'A guardar...' : 'Guardar Alterações'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: CADASTRAR COLABORADOR / EDUCADORA / ENCARREGADO */}
      {addStaffModalOpen && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-60 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-[#eee0d6]">
            <div className="flex items-center justify-between pb-3 border-b border-[#eee0d6]">
              <h3 className="font-bold text-sm text-[#211a14] font-['Quicksand']">
                Cadastrar Utilizador do Portal
              </h3>
              <button type="button" onClick={() => setAddStaffModalOpen(false)} className="p-1 text-[#8c6b6d]">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateStaff} className="space-y-3 text-xs">
              <div>
                <label className="font-bold text-[#5c3f42] block mb-1">
                  Perfil de Acesso *
                </label>
                <select
                  value={newStaffRole}
                  onChange={(e) => setNewStaffRole(e.target.value as any)}
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-white"
                >
                  <option value="Educadora (Tia)">Educadora (Tia - Observações & Chamadas)</option>
                  <option value="Direcção Pedagógica">Direcção Pedagógica (Turmas, Planos & SPO)</option>
                  <option value="Direcção Geral">Direcção Geral (Finanças, Acessos & Gestão)</option>
                  <option value="Pais">Pais / Encarregado de Educação</option>
                  <option value="Portaria">Portaria / Segurança</option>
                  <option value="SPO">SPO (Psicologia e Apoio)</option>
                </select>
              </div>

              {newStaffRole === 'Pais' && (
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">
                    Tipo de Relação / Parentesco com a Criança (Opcional)
                  </label>
                  <select
                    value={newStaffGuardianRelationship}
                    onChange={(e) => setNewStaffGuardianRelationship(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-white"
                  >
                    <option value="">A definir</option>
                    {GUARDIAN_RELATIONSHIP_OPTIONS.map((rel) => (
                      <option key={rel} value={rel}>
                        {rel}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="font-bold text-[#5c3f42] block mb-1">
                  Nome Completo *
                </label>
                <input
                  type="text"
                  required
                  value={newStaffName}
                  onChange={(e) => setNewStaffName(e.target.value)}
                  placeholder={newStaffRole === 'Educadora (Tia)' ? 'Ex: Clara Marques' : 'Ex: António Silva'}
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-[#fff8f5]"
                />
                {newStaffRole === 'Educadora (Tia)' && newStaffName.trim() && (
                  <p className="text-[11px] text-[#ed145b] font-bold mt-1">
                    Prefixo aplicado automaticamente: <span className="bg-pink-100 px-2 py-0.5 rounded">{formatEducatorName(newStaffName)}</span>
                  </p>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">
                    {newStaffRole === 'Pais' ? 'Telefone / WhatsApp (Opcional)' : 'Telefone (Opcional)'}
                  </label>
                  <input
                    type="tel"
                    value={newStaffPhone}
                    onChange={(e) => setNewStaffPhone(e.target.value)}
                    placeholder="+244 9xx xxx xxx"
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-[#fff8f5]"
                  />
                </div>
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">NIF (Opcional)</label>
                  <input
                    type="text"
                    value={newStaffNif}
                    onChange={(e) => setNewStaffNif(e.target.value)}
                    placeholder="541..."
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-[#fff8f5]"
                  />
                </div>
              </div>
              <div>
                <label className="font-bold text-[#5c3f42] block mb-1">E-mail de Acesso (Opcional)</label>
                <input
                  type="email"
                  value={newStaffEmail}
                  onChange={(e) => setNewStaffEmail(e.target.value)}
                  placeholder="Opcional — pode completar depois"
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-[#fff8f5]"
                />
              </div>

              <div className="space-y-2">
                <label className="font-bold text-[#5c3f42] block">Modo de Palavra-passe Inicial</label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setNewStaffUseDefaultPassword(true);
                      setNewStaffRequireChange(true);
                    }}
                    className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                      newStaffUseDefaultPassword
                        ? 'bg-amber-50 border-amber-300 text-[#211a14]'
                        : 'bg-[#fff8f5] border-[#eee0d6] text-[#5c3f42]'
                    }`}
                  >
                    <span className="font-bold block">Palavra-passe Padrão</span>
                    <span className="text-[10px] text-[#5c3f42]">Atualiza obrigatoriamente no 1.º login</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setNewStaffUseDefaultPassword(false)}
                    className={`p-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                      !newStaffUseDefaultPassword
                        ? 'bg-pink-50 border-pink-300 text-[#211a14]'
                        : 'bg-[#fff8f5] border-[#eee0d6] text-[#5c3f42]'
                    }`}
                  >
                    <span className="font-bold block">Definir Manualmente</span>
                    <span className="text-[10px] text-[#5c3f42]">Escolher senha personalizada</span>
                  </button>
                </div>

                {newStaffUseDefaultPassword ? (
                  <div className="p-3 rounded-xl bg-amber-50/70 border border-amber-200 text-[11px] text-amber-950 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold">Palavra-passe de 1.º acesso:</span>
                      <span className="font-mono font-extrabold bg-white px-2 py-0.5 rounded border border-amber-200 select-all">
                        {defaultStaffPassword || 'Gerada no servidor'}
                      </span>
                    </div>
                    <p className="text-amber-900">
                      Ao entrar com esta senha, o portal exigirá a criação de uma nova palavra-passe antes de liberar o acesso.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2 pt-1">
                    <input
                      type="password"
                      required={!newStaffUseDefaultPassword}
                      minLength={8}
                      value={newStaffPassword}
                      onChange={(e) => setNewStaffPassword(e.target.value)}
                      placeholder="Mínimo 8 caracteres"
                      className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-[#fff8f5]"
                    />
                    <label className="flex items-center gap-2 font-semibold text-[#5c3f42] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={newStaffRequireChange}
                        onChange={(e) => setNewStaffRequireChange(e.target.checked)}
                        className="accent-[#ed145b]"
                      />
                      <span>Exigir atualização para nova palavra-passe no primeiro login</span>
                    </label>
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setAddStaffModalOpen(false)} className="px-4 py-2 bg-[#faebe1] text-[#5c3f42] rounded-xl font-bold">
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 bg-[#ed145b] text-white rounded-xl font-bold hover:bg-pink-600 cursor-pointer disabled:opacity-60"
                >
                  {submitting ? 'A guardar...' : 'Criar Conta'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: EDITAR UTILIZADOR DO PORTAL */}
      {editStaffTarget && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-60 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-[#eee0d6]">
            <div className="flex items-center justify-between pb-3 border-b border-[#eee0d6]">
              <h3 className="font-bold text-sm text-[#211a14] font-['Quicksand']">
                Editar Utilizador do Portal
              </h3>
              <button
                type="button"
                onClick={() => setEditStaffTarget(null)}
                className="p-1 text-[#8c6b6d] cursor-pointer"
                aria-label="Fechar modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleUpdateStaff} className="space-y-3 text-xs">
              <div>
                <label className="font-bold text-[#5c3f42] block mb-1">
                  Perfil de Acesso *
                </label>
                <select
                  value={editStaffRole}
                  disabled={editStaffTarget.id === currentUser.id}
                  onChange={(e) => setEditStaffRole(e.target.value as any)}
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-white disabled:opacity-60"
                >
                  <option value="Educadora (Tia)">Educadora (Tia - Observações & Chamadas)</option>
                  <option value="Direcção Pedagógica">Direcção Pedagógica (Turmas, Planos & SPO)</option>
                  <option value="Direcção Geral">Direcção Geral (Finanças, Acessos & Gestão)</option>
                  <option value="Pais">Pais / Encarregado de Educação</option>
                  <option value="Portaria">Portaria / Segurança</option>
                  <option value="SPO">SPO (Psicologia e Apoio)</option>
                </select>
                {editStaffTarget.id === currentUser.id && (
                  <p className="text-[11px] text-[#8c6b6d] mt-1">
                    Por segurança, não é possível alterar o seu próprio perfil de acesso.
                  </p>
                )}
              </div>

              {editStaffRole === 'Pais' && (
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">
                    Tipo de Relação / Parentesco com a Criança (Opcional)
                  </label>
                  <select
                    value={editStaffGuardianRelationship}
                    onChange={(e) => setEditStaffGuardianRelationship(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-white"
                  >
                    <option value="">A definir</option>
                    {GUARDIAN_RELATIONSHIP_OPTIONS.map((rel) => (
                      <option key={rel} value={rel}>
                        {rel}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="font-bold text-[#5c3f42] block mb-1">
                  Nome Completo *
                </label>
                <input
                  type="text"
                  required
                  value={editStaffName}
                  onChange={(e) => setEditStaffName(e.target.value)}
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-[#fff8f5]"
                />
                {editStaffRole === 'Educadora (Tia)' && editStaffName.trim() && (
                  <p className="text-[11px] text-[#ed145b] font-bold mt-1">
                    Apresentação como Educadora: <span className="bg-pink-100 px-2 py-0.5 rounded">{formatEducatorName(editStaffName)}</span>
                  </p>
                )}
              </div>

              <div>
                <label className="font-bold text-[#5c3f42] block mb-1">E-mail de Acesso (Opcional)</label>
                <input
                  type="email"
                  value={editStaffEmail}
                  onChange={(e) => setEditStaffEmail(e.target.value)}
                  placeholder="Preencha para concluir o acesso por e-mail"
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-[#fff8f5]"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Telefone (Opcional)</label>
                  <input
                    type="text"
                    value={editStaffPhone}
                    onChange={(e) => setEditStaffPhone(e.target.value)}
                    placeholder="+244 9..."
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-[#fff8f5]"
                  />
                </div>
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">NIF (Opcional)</label>
                  <input
                    type="text"
                    value={editStaffNif}
                    onChange={(e) => setEditStaffNif(e.target.value)}
                    placeholder="541..."
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-[#fff8f5]"
                  />
                </div>
              </div>

              <div className="space-y-2">
                {editStaffTarget.id !== currentUser.id && (
                  <label className="flex items-start gap-2 p-2.5 rounded-xl bg-amber-50/70 border border-amber-200 text-[#211a14] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={editStaffResetDefault}
                      onChange={(e) => {
                        setEditStaffResetDefault(e.target.checked);
                        if (e.target.checked) setEditStaffPassword('');
                      }}
                      className="accent-amber-600 mt-0.5"
                    />
                    <div>
                      <span className="font-bold block">
                        Repor para palavra-passe padrão de 1.º acesso
                        {defaultStaffPassword ? ` (${defaultStaffPassword})` : ''}
                      </span>
                      <span className="text-[10px] text-[#5c3f42] block">
                        O utilizador entrará com a senha padrão e será obrigado a criar uma nova no próximo login.
                      </span>
                    </div>
                  </label>
                )}

                {!editStaffResetDefault && (
                  <div>
                    <label className="font-bold text-[#5c3f42] block mb-1">
                      Nova Palavra-passe Manual (Opcional, mín. 8 caracteres)
                    </label>
                    <input
                      type="password"
                      minLength={8}
                      value={editStaffPassword}
                      onChange={(e) => setEditStaffPassword(e.target.value)}
                      placeholder="Deixe vazio para manter a atual"
                      className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-[#fff8f5]"
                    />
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditStaffTarget(null)}
                  className="px-4 py-2 bg-[#faebe1] text-[#5c3f42] rounded-xl font-bold cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 bg-[#00a6c0] text-white rounded-xl font-bold hover:bg-sky-700 cursor-pointer disabled:opacity-60"
                >
                  {submitting ? 'A guardar...' : 'Guardar Alterações'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: EMITIR FATURA */}
      {addInvoiceModalOpen && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-60 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-3xl max-w-2xl w-full max-h-[92vh] overflow-y-auto p-6 space-y-4 shadow-2xl border border-[#eee0d6]">
            <div className="flex items-center justify-between pb-3 border-b border-[#eee0d6]">
              <h3 className="font-bold text-sm text-[#211a14] font-['Quicksand']">Emitir Fatura / Documento Fiscal (Kz)</h3>
              <button type="button" onClick={() => setAddInvoiceModalOpen(false)} className="p-1 text-[#8c6b6d] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateInvoice} className="space-y-3 text-xs">
              <div>
                <span className="font-bold text-[#5c3f42] block mb-1.5">Modo de Emissão</span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setInvElectronicMode(false);
                      if (invDocPrefix === 'FE') setInvDocPrefix('FT');
                    }}
                    className={`p-2.5 rounded-xl border text-left transition-colors cursor-pointer ${
                      !invElectronicMode
                        ? 'border-[#211a14] bg-[#fff8f5] text-[#211a14]'
                        : 'border-[#eee0d6] bg-white text-[#5c3f42] hover:bg-[#fff8f5]'
                    }`}
                  >
                    <p className="font-bold text-xs flex items-center gap-1.5">
                      <FileText className="w-3.5 h-3.5 text-[#ed145b]" />
                      <span>Faturação Normal</span>
                    </p>
                    <p className="text-[10px] opacity-80 mt-0.5">Séries FT, FR ou Proforma (PP)</p>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setInvElectronicMode(true);
                      setInvDocPrefix('FE');
                    }}
                    className={`p-2.5 rounded-xl border text-left transition-colors cursor-pointer ${
                      invElectronicMode
                        ? 'border-[#00a6c0] bg-sky-50 text-sky-950'
                        : 'border-[#eee0d6] bg-white text-[#5c3f42] hover:bg-sky-50/40'
                    }`}
                  >
                    <p className="font-bold text-xs flex items-center gap-1.5">
                      <ShieldCheck className="w-3.5 h-3.5 text-[#00a6c0]" />
                      <span>Faturação Eletrónica (FE)</span>
                    </p>
                    <p className="text-[10px] opacity-80 mt-0.5">Série FE-AGT + certificação FactPlus</p>
                  </button>
                </div>
              </div>

              {invElectronicMode && (
                <div className="p-3 rounded-2xl bg-sky-50/80 border border-sky-200 text-sky-950 space-y-1.5">
                  <div className="flex items-start gap-2">
                    <ShieldCheck className="w-4 h-4 text-[#00a6c0] shrink-0 mt-0.5" />
                    <div className="text-[11px] leading-snug">
                      <p className="font-bold">
                        Modo Faturação Eletrónica (FE) • Conformidade AGT via FactPlus
                      </p>
                      <p className="opacity-90 mt-0.5">
                        {factPlusStatus?.configured
                          ? 'Ligação ativa: o documento será transmitido e certificado automaticamente na emissão.'
                          : 'Pré-validação fiscal AGT local automática ativa na emissão do documento.'}
                      </p>
                    </div>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {studentsList.length > 0 && (
                  <div>
                    <label className="font-bold text-[#5c3f42] block mb-1">Criança Matriculada</label>
                    <select
                      value={invStudentId}
                      onChange={(e) => {
                        const st = studentsList.find((s) => s.id === e.target.value);
                        setInvStudentId(e.target.value);
                        if (st) {
                          setInvStudentName(st.name);
                          setInvGuardianName(st.responsible_name);
                          setInvClassGroup(st.classroom_name);
                        }
                      }}
                      className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-white"
                    >
                      <option value="">-- Preencher manualmente --</option>
                      {studentsList.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} ({s.classroom_name})
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {!invElectronicMode ? (
                  <div>
                    <label className="font-bold text-[#5c3f42] block mb-1">Tipo de Documento</label>
                    <select
                      value={invDocPrefix}
                      onChange={(e) => {
                        const val = e.target.value as 'FT' | 'FR' | 'PP' | 'FE';
                        if (val === 'FE') {
                          setInvElectronicMode(true);
                          setInvDocPrefix('FE');
                        } else {
                          setInvDocPrefix(val);
                        }
                      }}
                      className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-white"
                    >
                      <option value="FT">Fatura (FT) — Pagamento Pendente</option>
                      <option value="FR">Fatura-Recibo (FR) — Liquidada na Hora</option>
                      <option value="PP">Fatura Proforma (PP)</option>
                      <option value="FE">Fatura Eletrónica (FE) — AGT</option>
                    </select>
                  </div>
                ) : (
                  <div>
                    <label className="font-bold text-[#5c3f42] block mb-1">Tipo Fiscal na FactPlus (AGT)</label>
                    <select
                      value={invFactPlusDocType}
                      onChange={(e) => {
                        const val = e.target.value as 'factura' | 'factura-recibo' | 'proforma';
                        setInvFactPlusDocType(val);
                        setInvInitialStatus(val === 'factura-recibo' ? 'Liquidado' : 'Pendente');
                      }}
                      className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-white"
                    >
                      <option value="factura">Factura Eletrónica (FE) — Pagamento Pendente</option>
                      <option value="factura-recibo">Factura-Recibo Eletrónica (FE) — Liquidada</option>
                      <option value="proforma">Factura Proforma Eletrónica</option>
                    </select>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Nome da Criança *</label>
                  <input
                    type="text"
                    required
                    value={invStudentName}
                    onChange={(e) => setInvStudentName(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                  />
                </div>
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Encarregado / Adquirente *</label>
                  <input
                    type="text"
                    required
                    value={invGuardianName}
                    onChange={(e) => setInvGuardianName(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">NIF (AGT: 9-10 dígitos ou 999999999)</label>
                  <input
                    type="text"
                    value={invNif}
                    onChange={(e) => setInvNif(e.target.value)}
                    placeholder="999999999"
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6] font-mono"
                  />
                </div>
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Preço Unitário ({invCurrency}) *</label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={invAmount}
                    onChange={(e) => setInvAmount(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                  />
                </div>
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Quantidade</label>
                  <input
                    type="number"
                    min={1}
                    step={1}
                    value={invQuantity}
                    onChange={(e) => setInvQuantity(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="font-bold text-[#5c3f42]">Descrição do Serviço *</label>
                  <span className="text-[10px] text-[#8c6b6d]">
                    {invTaxRate === 0 ? `Isento IVA (${invTaxExemptionCode})` : `IVA ${invTaxRate}%`}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5 mb-2">
                  {[
                    { label: 'Propina Berçário', amount: '165000', code: 'PROP-BERC' },
                    { label: 'Propina Maternal', amount: '150000', code: 'PROP-MAT' },
                    { label: 'Propina Jardim', amount: '145000', code: 'PROP-JARD' },
                    { label: 'Alimentação & Lanches', amount: '45000', code: 'ALIM-EDU' },
                    { label: 'Matrícula / Inscrição', amount: '95000', code: 'MATR-EDU' }
                  ].map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => {
                        setInvDescription(preset.label);
                        setInvAmount(preset.amount);
                        setInvItemCode(preset.code);
                      }}
                      className="px-2 py-1 rounded-lg bg-[#fff8f5] hover:bg-[#faebe1] border border-[#eee0d6] text-[10px] font-bold text-[#5c3f42] cursor-pointer"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  required
                  value={invDescription}
                  onChange={(e) => setInvDescription(e.target.value)}
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                />
              </div>

              {invElectronicMode && (
                <div className="p-3.5 rounded-2xl bg-[#fff8f5] border border-[#eee0d6] space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-[11px] uppercase tracking-wider text-[#5c3f42]">
                      Campos Obrigatórios de Conformidade Fiscal (AGT)
                    </span>
                    <span className="text-[10px] font-bold text-[#00a6c0]">Certificação FactPlus</span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <div>
                      <label className="font-bold text-[#5c3f42] block mb-1">Morada Fiscal *</label>
                      <input
                        type="text"
                        required
                        value={invClientAddress}
                        onChange={(e) => setInvClientAddress(e.target.value)}
                        placeholder="Luanda, Angola"
                        className="w-full p-2 rounded-xl border border-[#eee0d6] bg-white"
                      />
                    </div>
                    <div>
                      <label className="font-bold text-[#5c3f42] block mb-1">Cidade / Província *</label>
                      <input
                        type="text"
                        required
                        value={invClientCity}
                        onChange={(e) => setInvClientCity(e.target.value)}
                        placeholder="Luanda"
                        className="w-full p-2 rounded-xl border border-[#eee0d6] bg-white"
                      />
                    </div>
                    <div>
                      <label className="font-bold text-[#5c3f42] block mb-1">Código Artigo / Serviço</label>
                      <input
                        type="text"
                        value={invItemCode}
                        onChange={(e) => setInvItemCode(e.target.value)}
                        placeholder="PROP-EDU"
                        className="w-full p-2 rounded-xl border border-[#eee0d6] bg-white font-mono"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <div>
                      <label className="font-bold text-[#5c3f42] block mb-1">Taxa de IVA (AGT)</label>
                      <select
                        value={invTaxRate}
                        onChange={(e) => setInvTaxRate(Number(e.target.value))}
                        className="w-full p-2 rounded-xl border border-[#eee0d6] bg-white"
                      >
                        <option value={0}>0% — Isento de IVA</option>
                        <option value={5}>5% — Taxa Reduzida</option>
                        <option value={7}>7% — Regime Simplificado</option>
                        <option value={14}>14% — Taxa Geral CIVA</option>
                      </select>
                    </div>

                    {invTaxRate === 0 ? (
                      <div>
                        <label className="font-bold text-[#5c3f42] block mb-1">Motivo de Isenção AGT *</label>
                        <select
                          value={invTaxExemptionCode}
                          onChange={(e) => setInvTaxExemptionCode(e.target.value)}
                          className="w-full p-2 rounded-xl border border-[#eee0d6] bg-white"
                        >
                          <option value="M10">M10 — Ensino / Educação (Art.º 12.º)</option>
                          <option value="M11">M11 — Saúde / Assistência</option>
                          <option value="M02">M02 — Não Sujeição</option>
                          <option value="M00">M00 — Regime Simplificado</option>
                        </select>
                      </div>
                    ) : (
                      <div>
                        <label className="font-bold text-[#5c3f42] block mb-1">Retenção na Fonte</label>
                        <select
                          value={invRetentionRate}
                          onChange={(e) => setInvRetentionRate(Number(e.target.value))}
                          className="w-full p-2 rounded-xl border border-[#eee0d6] bg-white"
                        >
                          <option value={0}>0% — Sem Retenção</option>
                          <option value={6.5}>6.5% — Serviços (II / IRT)</option>
                        </select>
                      </div>
                    )}

                    <div>
                      <label className="font-bold text-[#5c3f42] block mb-1">Moeda</label>
                      <select
                        value={invCurrency}
                        onChange={(e) => setInvCurrency(e.target.value as 'AOA' | 'USD' | 'EUR')}
                        className="w-full p-2 rounded-xl border border-[#eee0d6] bg-white"
                      >
                        <option value="AOA">AOA — Kwanza</option>
                        <option value="USD">USD — Dólar</option>
                        <option value="EUR">EUR — Euro</option>
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div>
                      <label className="font-bold text-[#5c3f42] block mb-1">E-mail Cliente (Opcional)</label>
                      <input
                        type="email"
                        value={invClientEmail}
                        onChange={(e) => setInvClientEmail(e.target.value)}
                        placeholder="encarregado@exemplo.ao"
                        className="w-full p-2 rounded-xl border border-[#eee0d6] bg-white"
                      />
                    </div>
                    <div>
                      <label className="font-bold text-[#5c3f42] block mb-1">Observações Fiscais (Opcional)</label>
                      <input
                        type="text"
                        value={invObservation}
                        onChange={(e) => setInvObservation(e.target.value)}
                        placeholder="Ex: Referente ao período letivo"
                        className="w-full p-2 rounded-xl border border-[#eee0d6] bg-white"
                      />
                    </div>
                  </div>

                  <div className="pt-2 border-t border-[#eee0d6] flex items-center justify-between text-[11px]">
                    <span className="text-[#5c3f42]">
                      Total Calculado ({Math.max(1, Number(invQuantity) || 1)} × {Number(invAmount || 0).toLocaleString('pt-PT')} + {invTaxRate}% IVA):
                    </span>
                    <strong className="text-sm text-[#00a6c0] tabular-nums">
                      {invCurrency === 'AOA' ? 'Kz' : invCurrency}{' '}
                      {(
                        Math.round(
                          (Number(invAmount) || 0) *
                            Math.max(1, Number(invQuantity) || 1) *
                            (1 + invTaxRate / 100) *
                            100
                        ) / 100
                      ).toLocaleString('pt-PT')}
                    </strong>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Método de Pagamento</label>
                  <select
                    value={invMethod}
                    onChange={(e) => setInvMethod(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-white"
                  >
                    <option>Multicaixa Express (MCX)</option>
                    <option>Referência Multicaixa</option>
                    <option>Transferência Bancária (AO06)</option>
                    <option>TPA Presencial</option>
                  </select>
                </div>
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Data de Vencimento</label>
                  <input
                    type="date"
                    value={invDueDate}
                    onChange={(e) => setInvDueDate(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setAddInvoiceModalOpen(false)} className="px-4 py-2 bg-[#faebe1] text-[#5c3f42] rounded-xl font-bold cursor-pointer">
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className={`px-4 py-2 text-white rounded-xl font-bold cursor-pointer disabled:opacity-60 flex items-center gap-1.5 ${
                    invElectronicMode
                      ? 'bg-[#00a6c0] hover:bg-sky-700'
                      : 'bg-[#ed145b] hover:bg-pink-600'
                  }`}
                >
                  {invElectronicMode && <ShieldCheck className="w-3.5 h-3.5" />}
                  <span>
                    {submitting
                      ? 'A emitir...'
                      : invElectronicMode
                      ? 'Emitir Fatura Eletrónica (FE)'
                      : 'Emitir Documento'}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: FATURAÇÃO EM LOTE (MENSALIDADES) */}
      {batchInvoiceModalOpen && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-60 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-3xl max-w-lg w-full p-6 space-y-4 shadow-2xl border border-[#eee0d6]">
            <div className="flex items-center justify-between pb-3 border-b border-[#eee0d6]">
              <div className="flex items-center gap-2">
                <Layers className="w-5 h-5 text-[#00a6c0]" />
                <h3 className="font-bold text-sm text-[#211a14] font-['Quicksand']">
                  Faturação em Lote (Mensalidades)
                </h3>
              </div>
              <button type="button" onClick={() => setBatchInvoiceModalOpen(false)} className="p-1 text-[#8c6b6d] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleBatchCreateInvoices} className="space-y-3 text-xs">
              <p className="text-[#5c3f42]">
                Emite automaticamente uma fatura sequencial para cada criança matriculada na turma selecionada. Crianças que já possuam fatura com a mesma descrição são ignoradas para evitar duplicação.
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Turma Alvo</label>
                  <select
                    value={batchClassFilter}
                    onChange={(e) => setBatchClassFilter(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-white"
                  >
                    <option value="todas">Todas as turmas ({studentsList.length} crianças)</option>
                    {groupedAllClassrooms.map((group) => (
                      <optgroup key={group.label} label={group.label}>
                        {group.items.map((c) => {
                          const count = studentsList.filter((s) => s.classroom_name === c.name).length;
                          return (
                            <option key={c.id} value={c.name}>
                              {c.name} ({count} crianças)
                            </option>
                          );
                        })}
                      </optgroup>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Série / Modo de Emissão</label>
                  <select
                    value={batchDocPrefix}
                    onChange={(e) => setBatchDocPrefix(e.target.value as 'FT' | 'FR' | 'PP' | 'FE')}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-white"
                  >
                    <option value="FT">Fatura Normal (FT)</option>
                    <option value="FE">Fatura Eletrónica (FE — AGT)</option>
                    <option value="PP">Proforma (PP)</option>
                  </select>
                </div>
              </div>

              {batchDocPrefix === 'FE' && (
                <div className="p-2.5 rounded-xl bg-sky-50 border border-sky-200 text-sky-950 text-[11px] flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-[#00a6c0] shrink-0" />
                  <span>
                    As faturas serão geradas na série eletrónica <strong>FE</strong> com pré-validação AGT, prontas para transmissão individual via FactPlus.
                  </span>
                </div>
              )}

              <div>
                <label className="font-bold text-[#5c3f42] block mb-1">Descrição da Mensalidade *</label>
                <input
                  type="text"
                  required
                  value={batchDescription}
                  onChange={(e) => setBatchDescription(e.target.value)}
                  placeholder="Ex: Mensalidade Dezembro 2026"
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Valor Unitário (Kz) *</label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={batchAmount}
                    onChange={(e) => setBatchAmount(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                  />
                </div>
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Método Padrão</label>
                  <select
                    value={batchMethod}
                    onChange={(e) => setBatchMethod(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-white"
                  >
                    <option>Multicaixa Express (MCX)</option>
                    <option>Referência Multicaixa</option>
                    <option>Transferência Bancária (AO06)</option>
                  </select>
                </div>
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Vencimento</label>
                  <input
                    type="date"
                    value={batchDueDate}
                    onChange={(e) => setBatchDueDate(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                  />
                </div>
              </div>

              <div className="bg-[#fff8f5] p-3 rounded-2xl border border-[#eee0d6] flex items-center justify-between">
                <span className="text-[#5c3f42]">
                  Abrangência selecionada:{' '}
                  <strong className="text-[#211a14]">
                    {batchClassFilter === 'todas'
                      ? studentsList.length
                      : studentsList.filter((s) => s.classroom_name === batchClassFilter).length}{' '}
                    criança(s)
                  </strong>
                </span>
                <span className="font-bold text-[#00a6c0]">
                  Kz {(
                    (batchClassFilter === 'todas'
                      ? studentsList.length
                      : studentsList.filter((s) => s.classroom_name === batchClassFilter).length) *
                    (Number(batchAmount) || 0)
                  ).toLocaleString('pt-PT')}
                </span>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setBatchInvoiceModalOpen(false)}
                  className="px-4 py-2 bg-[#faebe1] text-[#5c3f42] rounded-xl font-bold cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={submitting || studentsList.length === 0}
                  className="px-4 py-2 bg-[#00a6c0] text-white rounded-xl font-bold hover:bg-sky-700 cursor-pointer disabled:opacity-60"
                >
                  {submitting ? 'A gerar lote...' : 'Emitir Faturas em Lote'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: NOVA CIRCULAR */}
      {commsModalOpen && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-60 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-lg w-full p-6 space-y-4 shadow-2xl border border-[#eee0d6]">
            <div className="flex items-center justify-between pb-3 border-b border-[#eee0d6]">
              <h3 className="font-bold text-sm text-[#211a14] font-['Quicksand']">Publicar Circular Oficial</h3>
              <button type="button" onClick={() => setCommsModalOpen(false)} className="p-1 text-[#8c6b6d]">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateAnnouncement} className="space-y-3 text-xs">
              <div>
                <label className="font-bold text-[#5c3f42] block mb-1">Título *</label>
                <input
                  type="text"
                  required
                  value={annTitle}
                  onChange={(e) => setAnnTitle(e.target.value)}
                  placeholder="Ex: Reunião de Boas-Vindas & Portfólio"
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Destinatários</label>
                  <select
                    value={annTarget}
                    onChange={(e) => setAnnTarget(e.target.value as any)}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-white"
                  >
                    <option value="todos">Toda a Comunidade</option>
                    <option value="pais">Apenas Pais / Encarregados</option>
                    <option value="educadoras">Apenas Educadoras (Tias)</option>
                  </select>
                </div>
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Prioridade</label>
                  <select
                    value={annPriority}
                    onChange={(e) => setAnnPriority(e.target.value as any)}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-white"
                  >
                    <option value="normal">Normal</option>
                    <option value="importante">Importante</option>
                    <option value="urgente">Urgente</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="font-bold text-[#5c3f42] block mb-1">Canais</label>
                <div className="flex items-center gap-4 pt-1">
                  {['App Push', 'E-mail', 'SMS Alerta'].map((ch) => (
                    <label key={ch} className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={annChannels.includes(ch)}
                        onChange={() => toggleChannel(ch)}
                        className="rounded text-[#ed145b]"
                      />
                      <span>{ch}</span>
                    </label>
                  ))}
                </div>
              </div>
              <div>
                <label className="font-bold text-[#5c3f42] block mb-1">
                  Conteúdo {annAttachment ? '(Opcional com documento anexo)' : '*'}
                </label>
                <textarea
                  rows={3}
                  required={!annAttachment}
                  value={annContent}
                  onChange={(e) => setAnnContent(e.target.value)}
                  placeholder={annAttachment ? 'Resumo adicional da circular (opcional)...' : 'Escreva o texto da circular...'}
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                />
              </div>

              <div>
                <label className="font-bold text-[#5c3f42] block mb-1">
                  Importar Documento (PDF, Word, TXT ou Imagem até 3 MB)
                </label>
                {!annAttachment ? (
                  <label className="flex items-center justify-center gap-2 p-3.5 rounded-xl border-2 border-dashed border-[#e8d5c8] bg-[#fff8f5] hover:border-[#ed145b] hover:bg-pink-50/40 transition-colors cursor-pointer text-[#5c3f42]">
                    <Upload className="w-4 h-4 text-[#ed145b] shrink-0" />
                    <span className="font-semibold text-xs">
                      Selecionar documento do computador ou telemóvel
                    </span>
                    <input
                      type="file"
                      accept=".pdf,.doc,.docx,.txt,.png,.jpg,.jpeg,.webp"
                      onChange={handleAnnouncementFileChange}
                      className="sr-only"
                    />
                  </label>
                ) : (
                  <div className="flex items-center justify-between gap-2 p-3 rounded-xl border border-emerald-200 bg-emerald-50/70 text-emerald-900">
                    <div className="flex items-center gap-2 min-w-0">
                      <FileText className="w-4 h-4 text-emerald-700 shrink-0" />
                      <div className="min-w-0">
                        <p className="font-bold truncate text-xs">{annAttachment.name}</p>
                        <p className="text-[11px] opacity-80">
                          {Math.max(1, Math.round(annAttachment.size / 1024))} KB • Pronto para publicar
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setAnnAttachment(null);
                        setAnnAttachmentError(null);
                      }}
                      className="px-2.5 py-1 rounded-lg bg-white border border-emerald-200 text-rose-700 hover:bg-rose-50 font-bold text-[11px] shrink-0 cursor-pointer"
                    >
                      Remover
                    </button>
                  </div>
                )}
                {annAttachmentError && (
                  <p className="text-[11px] text-rose-700 font-semibold mt-1">{annAttachmentError}</p>
                )}
              </div>

              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={annAuthReq}
                  onChange={(e) => setAnnAuthReq(e.target.checked)}
                  className="rounded text-[#ed145b]"
                />
                <span className="font-semibold text-[#5c3f42]">Requer assinatura digital dos encarregados</span>
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setCommsModalOpen(false);
                    setAnnAttachmentError(null);
                  }}
                  className="px-4 py-2 bg-[#faebe1] text-[#5c3f42] rounded-xl font-bold"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 bg-[#ed145b] text-white rounded-xl font-bold hover:bg-pink-600 flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>{submitting ? 'A publicar...' : 'Publicar Circular'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: RESULTADO DA VALIDAÇÃO FACTPLUS */}
      {validationResultModal && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-60 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-lg w-full p-6 space-y-4 shadow-2xl border border-[#eee0d6]">
            <div className="flex items-center justify-between pb-3 border-b border-[#eee0d6]">
              <div className="flex items-center gap-2">
                <ShieldCheck className={`w-5 h-5 ${validationResultModal.valid ? 'text-emerald-600' : 'text-amber-600'}`} />
                <div>
                  <h3 className="font-bold text-sm text-[#211a14] font-['Quicksand']">
                    Validação Fiscal FactPlus (AGT)
                  </h3>
                  <p className="text-[11px] text-[#5c3f42] font-mono">
                    {validationResultModal.record.invoice_number}
                    {validationResultModal.reference ? ` • Ref FactPlus: ${validationResultModal.reference}` : ''}
                  </p>
                </div>
              </div>
              <button type="button" onClick={() => setValidationResultModal(null)} className="p-1 text-[#8c6b6d]">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div
              className={`rounded-xl p-3.5 border text-xs ${
                validationResultModal.valid
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-amber-50 border-amber-200 text-amber-900'
              }`}
            >
              <p className="font-bold">{validationResultModal.factplusStatus}</p>
              <p className="mt-1 text-[11px]">{validationResultModal.message}</p>
            </div>

            <div className="space-y-2">
              <p className="text-[11px] font-bold uppercase tracking-wider text-[#8c6b6d]">
                Verificações Fiscais da Fatura
              </p>
              <div className="divide-y divide-[#eee0d6] border border-[#eee0d6] rounded-xl overflow-hidden text-xs">
                {validationResultModal.checks.map((chk) => (
                  <div key={chk.key} className="px-3.5 py-2.5 flex items-start justify-between gap-3 bg-white">
                    <div>
                      <p className="font-bold text-[#211a14]">{chk.label}</p>
                      <p className="text-[11px] text-[#5c3f42]">{chk.detail}</p>
                    </div>
                    {chk.passed ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                    ) : (
                      <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                    )}
                  </div>
                ))}
              </div>
            </div>

            {validationResultModal.schemaColumnWarning && (
              <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-3">
                A fatura foi validada na FactPlus, mas as colunas de histórico FactPlus ainda não existem na tabela Supabase. Execute a migração SQL atualizada para guardar a referência permanentemente.
              </p>
            )}

            <div className="flex justify-end pt-1">
              <button
                type="button"
                onClick={() => setValidationResultModal(null)}
                className="px-4 py-2 bg-[#211a14] text-white rounded-xl text-xs font-bold cursor-pointer"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: VALIDAR REFERÊNCIA FACTPLUS EXISTENTE */}
      {verifyRefModalOpen && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-60 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-[#eee0d6]">
            <div className="flex items-center justify-between pb-3 border-b border-[#eee0d6]">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-5 h-5 text-[#00a6c0]" />
                <h3 className="font-bold text-sm text-[#211a14] font-['Quicksand']">
                  Validar Factura por Referência FactPlus
                </h3>
              </div>
              <button type="button" onClick={() => setVerifyRefModalOpen(false)} className="p-1 text-[#8c6b6d]">
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleVerifyFactPlusReference} className="space-y-3 text-xs">
              <div>
                <label className="font-bold text-[#5c3f42] block mb-1">Referência FactPlus *</label>
                <input
                  type="text"
                  required
                  value={verifyRefInput}
                  onChange={(e) => setVerifyRefInput(e.target.value)}
                  placeholder="Ex: FT 2026/1042"
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6] font-mono focus:outline-none focus:border-[#00a6c0]"
                />
              </div>

              <div>
                <label className="font-bold text-[#5c3f42] block mb-1">Tipo de Documento</label>
                <select
                  value={verifyRefDocType}
                  onChange={(e) => setVerifyRefDocType(e.target.value as 'factura' | 'factura-recibo' | 'proforma')}
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-white"
                >
                  <option value="factura">Factura</option>
                  <option value="factura-recibo">Factura-Recibo</option>
                  <option value="proforma">Factura Proforma</option>
                </select>
              </div>

              {financialRecords.length > 0 && (
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Associar a Lançamento (Opcional)</label>
                  <select
                    value={verifyRefRecordId}
                    onChange={(e) => setVerifyRefRecordId(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-white"
                  >
                    <option value="">-- Apenas consultar na FactPlus --</option>
                    {financialRecords.map((rec) => (
                      <option key={rec.id} value={rec.id}>
                        {rec.invoice_number} — {rec.student_name} (Kz {Number(rec.amount).toLocaleString('pt-PT')})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {verifyRefResult && (
                <div
                  className={`rounded-xl p-3 border text-xs ${
                    verifyRefResult.valid
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : 'bg-rose-50 border-rose-200 text-rose-900'
                  }`}
                >
                  <p className="font-bold">
                    {verifyRefResult.valid ? 'Documento Válido na FactPlus' : 'Não Validado'}
                    {verifyRefResult.statusText ? ` (${verifyRefResult.statusText})` : ''}
                  </p>
                  <p className="text-[11px] mt-0.5">{verifyRefResult.message}</p>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setVerifyRefModalOpen(false)}
                  className="px-4 py-2 bg-[#faebe1] text-[#5c3f42] rounded-xl font-bold"
                >
                  Fechar
                </button>
                <button
                  type="submit"
                  disabled={verifyingRef || !factPlusStatus?.configured}
                  className="px-4 py-2 bg-[#00a6c0] text-white rounded-xl font-bold hover:bg-cyan-700 cursor-pointer disabled:opacity-60"
                >
                  {verifyingRef ? 'A consultar...' : 'Validar na FactPlus'}
                </button>
              </div>

              {!factPlusStatus?.configured && (
                <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-2.5">
                  A consulta online de referências na FactPlus ainda não está ativa no servidor.
                </p>
              )}
            </form>
          </div>
        </div>
      )}

      {/* MODAL: REGISTAR DESPESA / FOLHA SALARIAL */}
      {addExpenseModalOpen && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-60 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-3xl max-w-lg w-full p-6 space-y-4 shadow-2xl border border-[#eee0d6]">
            <div className="flex items-center justify-between pb-3 border-b border-[#eee0d6]">
              <div className="flex items-center gap-2">
                <TrendingDown className="w-5 h-5 text-[#ed145b]" />
                <h3 className="font-bold text-sm text-[#211a14] font-['Quicksand']">
                  Registar Despesa Escolar / Folha Salarial
                </h3>
              </div>
              <button type="button" onClick={() => setAddExpenseModalOpen(false)} className="p-1 text-[#8c6b6d] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateExpense} className="space-y-3 text-xs">
              <div>
                <span className="font-bold text-[#5c3f42] block mb-1">Atalhos Comuns</span>
                <div className="flex flex-wrap gap-1.5">
                  {[
                    {
                      label: 'Folha Salarial Tias',
                      cat: 'Folha Salarial & Tias' as ExpenseCategory,
                      desc: 'Vencimentos Mensais Equipa Pedagógica',
                      sup: 'Equipa Jardim Escola Mayelin'
                    },
                    {
                      label: 'Cabaz Alimentar Cantina',
                      cat: 'Alimentação & Cantina' as ExpenseCategory,
                      desc: 'Compras Semanais Refeitório & Lanches',
                      sup: 'Fornecedor Alimentar'
                    },
                    {
                      label: 'Renda / Água / Energia',
                      cat: 'Renda, Água & Energia' as ExpenseCategory,
                      desc: 'Fatura Mensal ENDE / EPAL / Arrendamento',
                      sup: 'Serviços Essenciais'
                    },
                    {
                      label: 'Material Didático',
                      cat: 'Material Pedagógico' as ExpenseCategory,
                      desc: 'Jogos Lúdicos, Tintas e Papéis',
                      sup: 'Papelaria Escolar'
                    }
                  ].map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() => {
                        setExpCategory(p.cat);
                        setExpDescription(p.desc);
                        setExpSupplierName(p.sup);
                      }}
                      className="px-2 py-1 rounded-lg bg-[#fff8f5] hover:bg-[#faebe1] border border-[#eee0d6] text-[10px] font-bold text-[#5c3f42] cursor-pointer"
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Categoria *</label>
                  <select
                    value={expCategory}
                    onChange={(e) => setExpCategory(e.target.value as ExpenseCategory)}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-white"
                  >
                    <option value="Folha Salarial & Tias">Folha Salarial & Tias</option>
                    <option value="Alimentação & Cantina">Alimentação & Cantina</option>
                    <option value="Material Pedagógico">Material Pedagógico</option>
                    <option value="Renda, Água & Energia">Renda, Água & Energia</option>
                    <option value="Manutenção & Limpeza">Manutenção & Limpeza</option>
                    <option value="Impostos & Segurança Social">Impostos & Segurança Social</option>
                    <option value="Outros Custos">Outros Custos</option>
                  </select>
                </div>
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Estado do Pagamento</label>
                  <select
                    value={expStatus}
                    onChange={(e) => setExpStatus(e.target.value as 'Pago' | 'Agendado' | 'Pendente')}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-white"
                  >
                    <option value="Pago">Pago (Efetuado)</option>
                    <option value="Agendado">Agendado</option>
                    <option value="Pendente">Por Pagar (Pendente)</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Fornecedor / Colaborador *</label>
                  <input
                    type="text"
                    required
                    value={expSupplierName}
                    onChange={(e) => setExpSupplierName(e.target.value)}
                    placeholder="Ex: Kero Comercial / Tia Clara"
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                  />
                </div>
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">NIF do Fornecedor (Opcional)</label>
                  <input
                    type="text"
                    value={expSupplierNif}
                    onChange={(e) => setExpSupplierNif(e.target.value)}
                    placeholder="541..."
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6] font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="font-bold text-[#5c3f42] block mb-1">Descrição da Despesa *</label>
                <input
                  type="text"
                  required
                  value={expDescription}
                  onChange={(e) => setExpDescription(e.target.value)}
                  placeholder="Ex: Vencimento Novembro 2026 / Frutas e Laticínios"
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Montante (Kz) *</label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={expAmount}
                    onChange={(e) => setExpAmount(e.target.value)}
                    placeholder="120000"
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                  />
                </div>
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Método</label>
                  <select
                    value={expMethod}
                    onChange={(e) => setExpMethod(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-white"
                  >
                    <option>Transferência Bancária (AO06)</option>
                    <option>Multicaixa Express (MCX)</option>
                    <option>TPA / Cartão Multicaixa</option>
                    <option>Numerário / Caixa Pequena</option>
                  </select>
                </div>
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Data</label>
                  <input
                    type="date"
                    value={expDate}
                    onChange={(e) => setExpDate(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                  />
                </div>
              </div>

              <div>
                <label className="font-bold text-[#5c3f42] block mb-1">Notas / N.º Fatura Fornecedor (Opcional)</label>
                <input
                  type="text"
                  value={expNotes}
                  onChange={(e) => setExpNotes(e.target.value)}
                  placeholder="Ex: Fatura FT-9021 anexada no arquivo físico"
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setAddExpenseModalOpen(false)}
                  className="px-4 py-2 bg-[#faebe1] text-[#5c3f42] rounded-xl font-bold cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 bg-[#211a14] text-white rounded-xl font-bold hover:bg-[#382b22] cursor-pointer disabled:opacity-60"
                >
                  {submitting ? 'A gravar...' : 'Gravar Despesa'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: CONFIRMAR ANULAÇÃO / CANCELAMENTO DE FATURA */}
      {cancelInvoiceTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="cancel-invoice-modal-title"
          className="fixed inset-0 z-60 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div className="bg-white rounded-3xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-[#eee0d6]">
            <div className="flex items-center justify-between pb-3 border-b border-[#eee0d6]">
              <div className="flex items-center gap-2">
                <Ban className="w-5 h-5 text-rose-600" />
                <h3
                  id="cancel-invoice-modal-title"
                  className="font-bold text-sm text-[#211a14] font-['Quicksand']"
                >
                  Cancelar Fatura {cancelInvoiceTarget.invoice_number}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => {
                  setCancelInvoiceTarget(null);
                  setCancelInvoiceReason('');
                }}
                className="p-1 text-[#8c6b6d] hover:text-[#211a14] cursor-pointer"
                aria-label="Fechar modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-900 space-y-1">
              <p className="font-bold">
                {cancelInvoiceTarget.student_name} · Kz{' '}
                {Number(cancelInvoiceTarget.amount || 0).toLocaleString('pt-PT')}
              </p>
              <p className="text-[11px]">
                Esta ação altera o estado fiscal da fatura para <strong>Cancelada / Anulada</strong>
                {cancelInvoiceTarget.factplus_reference
                  ? ` e comunica a anulação à FactPlus (Ref. ${cancelInvoiceTarget.factplus_reference}).`
                  : '.'}
              </p>
            </div>

            <form onSubmit={handleConfirmCancelInvoice} className="space-y-3 text-xs">
              <div>
                <label
                  htmlFor="cancel-invoice-reason"
                  className="font-bold text-[#5c3f42] block mb-1"
                >
                  Motivo do Cancelamento (Opcional)
                </label>
                <input
                  id="cancel-invoice-reason"
                  type="text"
                  maxLength={200}
                  value={cancelInvoiceReason}
                  onChange={(e) => setCancelInvoiceReason(e.target.value)}
                  placeholder="Ex: Emissão em duplicado ou correção de NIF"
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6] focus:outline-none focus:border-rose-500"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setCancelInvoiceTarget(null);
                    setCancelInvoiceReason('');
                  }}
                  className="px-4 py-2 bg-[#faebe1] text-[#5c3f42] rounded-xl font-bold cursor-pointer"
                >
                  Voltar
                </button>
                <button
                  type="submit"
                  disabled={cancelingInvoice}
                  className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  {cancelingInvoice ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Ban className="w-3.5 h-3.5" />
                  )}
                  <span>{cancelingInvoice ? 'A cancelar...' : 'Confirmar Cancelamento'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: IMPORTAR ALUNOS & ENCARREGADOS EM MASSA VIA EXCEL */}
      {excelImportModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="excel-import-modal-title"
          className="fixed inset-0 z-60 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
        >
          <div className="bg-white rounded-3xl max-w-4xl w-full max-h-[92vh] flex flex-col shadow-2xl border border-[#eee0d6] overflow-hidden">
            {/* Cabeçalho */}
            <div className="px-6 py-4 border-b border-[#eee0d6] flex items-center justify-between bg-[#fff8f5]">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
                  <FileSpreadsheet className="w-4 h-4" />
                </div>
                <div>
                  <h3
                    id="excel-import-modal-title"
                    className="font-bold text-sm text-[#211a14] font-['Quicksand']"
                  >
                    Importar Alunos e Encarregados via Excel
                  </h3>
                  <p className="text-[11px] text-[#5c3f42]">
                    Carregue um ficheiro .xlsx ou .csv para matricular crianças e criar contas de encarregados em massa
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setExcelImportModalOpen(false)}
                className="p-1.5 text-[#8c6b6d] hover:text-[#211a14] cursor-pointer"
                aria-label="Fechar modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Corpo rolável */}
            <div className="p-6 space-y-4 overflow-y-auto flex-1 text-xs">
              {/* Modelo Excel & Upload */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="p-4 rounded-2xl border border-[#eee0d6] bg-[#fff8f5] flex flex-col justify-between gap-3">
                  <div className="space-y-1">
                    <p className="font-bold text-[#211a14]">1. Descarregar Modelo</p>
                    <p className="text-[11px] text-[#5c3f42]">
                      Folha Excel pronta com exemplos de colunas (Criança, Idade, Turma, Alergias, Encarregado, Relação, E-mail, Telefone, NIF).
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={excelDownloadingTemplate}
                    onClick={handleDownloadExcelTemplate}
                    className="w-full min-h-[38px] px-3 py-2 rounded-xl bg-white border border-[#eee0d6] hover:bg-[#faebe1] text-[#211a14] font-bold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60"
                  >
                    <Download className="w-3.5 h-3.5 text-[#ed145b]" />
                    <span>{excelDownloadingTemplate ? 'A gerar modelo...' : 'Baixar Modelo (.xlsx)'}</span>
                  </button>
                </div>

                <label className="md:col-span-2 p-4 rounded-2xl border-2 border-dashed border-[#e8d5c8] bg-white hover:border-emerald-500 transition-colors cursor-pointer flex flex-col sm:flex-row items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
                      <Upload className="w-5 h-5" />
                    </div>
                    <div>
                      <p className="font-bold text-[#211a14]">
                        {excelFileName
                          ? `Ficheiro carregado: ${excelFileName}`
                          : '2. Selecionar Ficheiro Excel (.xlsx) ou CSV'}
                      </p>
                      <p className="text-[11px] text-[#5c3f42]">
                        Aceita folha única, folhas separadas ou listas com dados incompletos (até 4 MB).
                      </p>
                    </div>
                  </div>
                  <span className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shrink-0">
                    {excelParsing ? 'A analisar...' : 'Escolher Excel'}
                  </span>
                  <input
                    type="file"
                    accept=".xlsx,.csv,.tsv,.txt"
                    onChange={handleExcelFileSelect}
                    className="sr-only"
                  />
                </label>
              </div>

              {defaultStaffPassword && (
                <div className="p-3 rounded-2xl bg-amber-50/80 border border-amber-200 text-amber-950 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px]">
                  <span>
                    Novas contas de encarregados criadas por Excel recebem a palavra-passe provisória de 1.º acesso e definem a sua senha pessoal ao entrar.
                  </span>
                  <span className="font-mono font-extrabold bg-white px-2.5 py-1 rounded-lg border border-amber-200 select-all shrink-0">
                    {defaultStaffPassword}
                  </span>
                </div>
              )}

              {excelParsedData && excelParsedData.warnings.length > 0 && (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 space-y-1 text-[11px]">
                  {excelParsedData.warnings.map((w, idx) => (
                    <p key={idx} className="flex items-start gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-700" />
                      <span>{w}</span>
                    </p>
                  ))}
                </div>
              )}

              {excelError && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 flex items-start gap-2 text-[11px]">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span className="font-semibold">{excelError}</span>
                </div>
              )}

              {excelParsedData && (() => {
                const newStudents = excelParsedData.students.filter((st) => st.valid && !st.alreadyExists);
                const newGuardians = excelParsedData.guardians.filter((g) => g.valid && !g.alreadyExists);
                const invalidStudentsCount = excelParsedData.students.filter((st) => !st.valid).length;
                const invalidGuardiansCount = excelParsedData.guardians.filter((g) => !g.valid).length;

                return (
                  <div className="space-y-3">
                    {/* Resumo e abas */}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-[#fff8f5] p-3 rounded-2xl border border-[#eee0d6]">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setExcelPreviewTab('students')}
                          className={`px-3 py-1.5 rounded-xl font-bold text-xs transition-colors cursor-pointer ${
                            excelPreviewTab === 'students'
                              ? 'bg-[#fd9924] text-white'
                              : 'bg-white border border-[#eee0d6] text-[#5c3f42]'
                          }`}
                        >
                          Alunos ({excelParsedData.students.length})
                        </button>
                        <button
                          type="button"
                          onClick={() => setExcelPreviewTab('guardians')}
                          className={`px-3 py-1.5 rounded-xl font-bold text-xs transition-colors cursor-pointer ${
                            excelPreviewTab === 'guardians'
                              ? 'bg-[#ed145b] text-white'
                              : 'bg-white border border-[#eee0d6] text-[#5c3f42]'
                          }`}
                        >
                          Encarregados ({excelParsedData.guardians.length})
                        </button>
                        <span className="text-[11px] font-bold text-emerald-700 px-2">
                          Selecionados: {excelSelectedStudentKeys.size} aluno(s) •{' '}
                          {excelCreateGuardianAccounts ? excelSelectedGuardianKeys.size : 0} encarregado(s)
                        </span>
                      </div>

                      <div className="flex items-center gap-2 flex-wrap">
                        {excelPreviewTab === 'students' && newStudents.length > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              if (excelSelectedStudentKeys.size === newStudents.length) {
                                setExcelSelectedStudentKeys(new Set());
                              } else {
                                setExcelSelectedStudentKeys(
                                  new Set(newStudents.map((st) => getExcelRowKey(st.sheetName, st.rowNumber)))
                                );
                              }
                            }}
                            className="px-2.5 py-1.5 rounded-xl bg-white border border-[#eee0d6] font-bold text-[11px] text-[#211a14] hover:bg-[#faebe1] cursor-pointer"
                          >
                            {excelSelectedStudentKeys.size === newStudents.length
                              ? 'Desmarcar Alunos'
                              : 'Selecionar Novos Alunos'}
                          </button>
                        )}
                        {excelPreviewTab === 'guardians' && newGuardians.length > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              if (excelSelectedGuardianKeys.size === newGuardians.length) {
                                setExcelSelectedGuardianKeys(new Set());
                              } else {
                                setExcelSelectedGuardianKeys(
                                  new Set(newGuardians.map((g) => getExcelRowKey(g.sheetName, g.rowNumber)))
                                );
                              }
                            }}
                            className="px-2.5 py-1.5 rounded-xl bg-white border border-[#eee0d6] font-bold text-[11px] text-[#211a14] hover:bg-[#faebe1] cursor-pointer"
                          >
                            {excelSelectedGuardianKeys.size === newGuardians.length
                              ? 'Desmarcar Encarregados'
                              : 'Selecionar Novos Encarregados'}
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Aplicar Turma em Massa no Excel */}
                    {excelPreviewTab === 'students' && classesList.length > 0 && excelParsedData.students.length > 0 && (
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2.5 rounded-xl bg-sky-50/70 border border-sky-200 text-[11px]">
                        <span className="font-bold text-[#211a14]">
                          Atribuir turma em massa aos alunos do ficheiro:
                        </span>
                        <div className="flex items-center gap-2 flex-wrap">
                          <select
                            value={excelBulkTargetClassId || classesList[0]?.id || ''}
                            onChange={(e) => setExcelBulkTargetClassId(e.target.value)}
                            className="p-1.5 rounded-lg border border-sky-200 bg-white font-semibold text-[#211a14]"
                          >
                            {groupedAllClassrooms.map((group) => (
                              <optgroup key={group.label} label={group.label}>
                                {group.items.map((c) => (
                                  <option key={c.id} value={c.id}>
                                    {c.name}
                                  </option>
                                ))}
                              </optgroup>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => {
                              const targetId = excelBulkTargetClassId || classesList[0]?.id;
                              if (!targetId) return;
                              setExcelClassroomOverrides((prev) => {
                                const next = { ...prev };
                                for (const st of excelParsedData.students) {
                                  if (!st.classroomExists) {
                                    next[getExcelRowKey(st.sheetName, st.rowNumber)] = targetId;
                                  }
                                }
                                return next;
                              });
                            }}
                            className="px-2.5 py-1.5 rounded-lg bg-white border border-sky-300 text-sky-900 font-bold hover:bg-sky-100 cursor-pointer"
                          >
                            Aplicar aos Sem Turma
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const targetId = excelBulkTargetClassId || classesList[0]?.id;
                              if (!targetId) return;
                              const next: Record<string, string> = {};
                              for (const st of excelParsedData.students) {
                                next[getExcelRowKey(st.sheetName, st.rowNumber)] = targetId;
                              }
                              setExcelClassroomOverrides(next);
                            }}
                            className="px-2.5 py-1.5 rounded-lg bg-[#00a6c0] text-white font-bold hover:bg-sky-700 cursor-pointer"
                          >
                            Aplicar a Todos
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Tabela de Alunos */}
                    {excelPreviewTab === 'students' && (
                      <div className="border border-[#eee0d6] rounded-2xl overflow-hidden">
                        {excelParsedData.students.length === 0 ? (
                          <div className="p-6 text-center text-xs text-[#5c3f42]">
                            Nenhum aluno encontrado neste ficheiro (apenas encarregados).
                          </div>
                        ) : (
                          <div className="overflow-x-auto max-h-72 overflow-y-auto">
                            <table className="w-full text-left text-xs">
                              <thead className="bg-[#fff8f5] border-b border-[#eee0d6] text-[#5c3f42] font-bold uppercase text-[10px] sticky top-0 z-10">
                                <tr>
                                  <th className="p-2.5 w-8">Imp.</th>
                                  <th className="p-2.5">Linha & Criança</th>
                                  <th className="p-2.5">Turma</th>
                                  <th className="p-2.5">Encarregado & E-mail</th>
                                  <th className="p-2.5">Telefone Encarregado</th>
                                  <th className="p-2.5">Relação</th>
                                  <th className="p-2.5">Alergias</th>
                                  <th className="p-2.5">Estado</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-[#eee0d6]">
                                {excelParsedData.students.map((st) => {
                                  const key = getExcelRowKey(st.sheetName, st.rowNumber);
                                  const disabled = !st.valid || st.alreadyExists;
                                  const checked = !disabled && excelSelectedStudentKeys.has(key);
                                  const overrideClassId = excelClassroomOverrides[key] ?? st.matchedClassroomId ?? '';
                                  const studentRel = excelStudentRelOverrides[key] ?? st.guardianRelationship ?? '';
                                  const studentPhone = excelStudentPhoneOverrides[key] ?? st.guardianPhone ?? '';
                                  return (
                                    <tr
                                      key={key}
                                      className={disabled ? 'bg-stone-50 opacity-70' : 'hover:bg-[#fff1e7]/60'}
                                    >
                                      <td className="p-2.5">
                                        <input
                                          type="checkbox"
                                          disabled={disabled}
                                          checked={checked}
                                          onChange={(e) => {
                                            setExcelSelectedStudentKeys((prev) => {
                                              const next = new Set(prev);
                                              if (e.target.checked) next.add(key);
                                              else next.delete(key);
                                              return next;
                                            });
                                          }}
                                          className="accent-[#fd9924]"
                                        />
                                      </td>
                                      <td className="p-2.5">
                                        <p className="font-bold text-[#211a14]">{st.name || '—'}</p>
                                        <span className="text-[10px] text-[#5c3f42]">
                                          Linha {st.rowNumber} ({st.sheetName}) • {st.age}
                                        </span>
                                      </td>
                                      <td className="p-2.5">
                                        {classesList.length > 0 && !disabled ? (
                                          <select
                                            value={overrideClassId}
                                            onChange={(e) =>
                                              setExcelClassroomOverrides((prev) => ({
                                                ...prev,
                                                [key]: e.target.value
                                              }))
                                            }
                                            className="w-full max-w-[170px] p-1.5 rounded-lg border border-[#eee0d6] bg-white text-[11px]"
                                          >
                                            {!st.classroomExists && (
                                              <option value="">
                                                {st.classroomName === 'A definir' || !st.classroomName
                                                  ? 'A definir'
                                                  : `${st.classroomName} (Nova / Texto)`}
                                              </option>
                                            )}
                                            {groupedAllClassrooms.map((group) => (
                                              <optgroup key={group.label} label={group.label}>
                                                {group.items.map((c) => (
                                                  <option key={c.id} value={c.id}>
                                                    {c.name}
                                                  </option>
                                                ))}
                                              </optgroup>
                                            ))}
                                          </select>
                                        ) : (
                                          <span className="font-semibold text-[#211a14]">{st.classroomName || 'A definir'}</span>
                                        )}
                                      </td>
                                      <td className="p-2.5">
                                        <p className="font-semibold text-[#211a14]">{st.responsibleName || 'A definir'}</p>
                                        <span className="text-[10px] text-[#5c3f42] block">
                                          {st.guardianEmail || 'Sem e-mail'}
                                        </span>
                                      </td>
                                      <td className="p-2.5">
                                        {!disabled ? (
                                          <input
                                            type="tel"
                                            value={studentPhone}
                                            onChange={(e) =>
                                              setExcelStudentPhoneOverrides((prev) => ({
                                                ...prev,
                                                [key]: e.target.value
                                              }))
                                            }
                                            placeholder="+244 9xx..."
                                            aria-label={`Telefone do encarregado linha ${st.rowNumber}`}
                                            className="w-full max-w-[130px] p-1.5 rounded-lg border border-[#eee0d6] bg-white text-[11px]"
                                          />
                                        ) : (
                                          <span className="text-[10px] text-[#5c3f42]">{studentPhone || '—'}</span>
                                        )}
                                      </td>
                                      <td className="p-2.5">
                                        {!disabled ? (
                                          <select
                                            value={studentRel}
                                            onChange={(e) =>
                                              setExcelStudentRelOverrides((prev) => ({
                                                ...prev,
                                                [key]: e.target.value
                                              }))
                                            }
                                            className="w-full max-w-[130px] p-1.5 rounded-lg border border-[#eee0d6] bg-white text-[11px]"
                                          >
                                            <option value="">A definir</option>
                                            {GUARDIAN_RELATIONSHIP_OPTIONS.map((rel) => (
                                              <option key={rel} value={rel}>
                                                {rel}
                                              </option>
                                            ))}
                                          </select>
                                        ) : (
                                          <span className="text-[10px] text-[#5c3f42]">{studentRel || 'A definir'}</span>
                                        )}
                                      </td>
                                      <td className="p-2.5">
                                        <span className="text-[10px] text-[#5c3f42]">
                                          {st.allergies.length > 0 ? st.allergies.join(', ') : 'Sem restrições'}
                                        </span>
                                      </td>
                                      <td className="p-2.5">
                                        {!st.valid ? (
                                          <span className="px-2 py-0.5 rounded bg-rose-100 text-rose-800 font-bold text-[10px]">
                                            {st.validationError}
                                          </span>
                                        ) : st.alreadyExists ? (
                                          <span className="px-2 py-0.5 rounded bg-stone-200 text-stone-700 font-bold text-[10px]">
                                            {st.duplicateReason || 'Duplicado'}
                                          </span>
                                        ) : st.incompleteFields && st.incompleteFields.length > 0 ? (
                                          <div className="space-y-0.5">
                                            <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-bold text-[10px] inline-block">
                                              Incompleto (será cadastrado)
                                            </span>
                                            <span className="block text-[9px] text-amber-800 max-w-[180px] leading-tight">
                                              Falta: {st.incompleteFields.join(', ')}
                                            </span>
                                          </div>
                                        ) : (
                                          <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-bold text-[10px]">
                                            Pronto a matricular
                                          </span>
                                        )}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Tabela de Encarregados */}
                    {excelPreviewTab === 'guardians' && (
                      <div className="border border-[#eee0d6] rounded-2xl overflow-hidden">
                        {excelParsedData.guardians.length === 0 ? (
                          <div className="p-6 text-center text-xs text-[#5c3f42]">
                            Nenhum encarregado identificado no ficheiro.
                          </div>
                        ) : (
                          <div className="overflow-x-auto max-h-72 overflow-y-auto">
                            <table className="w-full text-left text-xs">
                              <thead className="bg-[#fff8f5] border-b border-[#eee0d6] text-[#5c3f42] font-bold uppercase text-[10px] sticky top-0 z-10">
                                <tr>
                                  <th className="p-2.5 w-8">Criar</th>
                                  <th className="p-2.5">Encarregado</th>
                                  <th className="p-2.5">Relação</th>
                                  <th className="p-2.5">E-mail de Acesso</th>
                                  <th className="p-2.5">Telefone & NIF</th>
                                  <th className="p-2.5">Estado</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-[#eee0d6]">
                                {excelParsedData.guardians.map((g) => {
                                  const key = getExcelRowKey(g.sheetName, g.rowNumber);
                                  const disabled = !g.valid || g.alreadyExists || !excelCreateGuardianAccounts;
                                  const checked = !disabled && excelSelectedGuardianKeys.has(key);
                                  const guardianRel = excelGuardianRelOverrides[key] ?? g.guardianRelationship ?? '';
                                  return (
                                    <tr
                                      key={key}
                                      className={!g.valid || g.alreadyExists ? 'bg-stone-50 opacity-70' : 'hover:bg-[#fff1e7]/60'}
                                    >
                                      <td className="p-2.5">
                                        <input
                                          type="checkbox"
                                          disabled={disabled}
                                          checked={checked}
                                          onChange={(e) => {
                                            setExcelSelectedGuardianKeys((prev) => {
                                              const next = new Set(prev);
                                              if (e.target.checked) next.add(key);
                                              else next.delete(key);
                                              return next;
                                            });
                                          }}
                                          className="accent-[#ed145b]"
                                        />
                                      </td>
                                      <td className="p-2.5">
                                        <p className="font-bold text-[#211a14]">{g.name || '—'}</p>
                                        <span className="text-[10px] text-[#5c3f42]">
                                          Linha {g.rowNumber} ({g.sheetName})
                                        </span>
                                      </td>
                                      <td className="p-2.5">
                                        {!disabled ? (
                                          <select
                                            value={guardianRel}
                                            onChange={(e) =>
                                              setExcelGuardianRelOverrides((prev) => ({
                                                ...prev,
                                                [key]: e.target.value
                                              }))
                                            }
                                            className="w-full max-w-[130px] p-1.5 rounded-lg border border-[#eee0d6] bg-white text-[11px]"
                                          >
                                            <option value="">A definir</option>
                                            {GUARDIAN_RELATIONSHIP_OPTIONS.map((rel) => (
                                              <option key={rel} value={rel}>
                                                {rel}
                                              </option>
                                            ))}
                                          </select>
                                        ) : (
                                          <span className="text-[10px] text-[#5c3f42]">{guardianRel || 'A definir'}</span>
                                        )}
                                      </td>
                                      <td className="p-2.5 font-mono text-[11px] text-[#211a14]">
                                        {g.email || (
                                          <span className="text-amber-700 font-sans font-semibold">
                                            Provisório (sem e-mail)
                                          </span>
                                        )}
                                      </td>
                                      <td className="p-2.5 text-[11px] text-[#5c3f42]">
                                        {[g.phone, g.nif ? `NIF: ${g.nif}` : ''].filter(Boolean).join(' • ') || '—'}
                                      </td>
                                      <td className="p-2.5">
                                        {!g.valid ? (
                                          <span className="px-2 py-0.5 rounded bg-rose-100 text-rose-800 font-bold text-[10px]">
                                            {g.validationError}
                                          </span>
                                        ) : g.alreadyExists ? (
                                          <span className="px-2 py-0.5 rounded bg-sky-100 text-sky-800 font-bold text-[10px]">
                                            Já registado (será associado)
                                          </span>
                                        ) : g.incompleteFields && g.incompleteFields.length > 0 ? (
                                          <div className="space-y-0.5">
                                            <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-bold text-[10px] inline-block">
                                              Incompleto (será criado)
                                            </span>
                                            <span className="block text-[9px] text-amber-800 max-w-[180px] leading-tight">
                                              {g.incompleteFields.join(', ')}
                                            </span>
                                          </div>
                                        ) : (
                                          <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-bold text-[10px]">
                                            Nova conta (1.º acesso)
                                          </span>
                                        )}
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    )}

                    {(invalidStudentsCount > 0 || invalidGuardiansCount > 0) && (
                      <p className="text-[11px] text-rose-700 font-semibold">
                        Registos totalmente vazios ou sem identificação são ignorados ({invalidStudentsCount} aluno(s), {invalidGuardiansCount} encarregado(s)).
                      </p>
                    )}

                    <label className="flex items-center gap-2 text-xs font-semibold text-[#5c3f42] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={excelCreateGuardianAccounts}
                        onChange={(e) => setExcelCreateGuardianAccounts(e.target.checked)}
                        className="accent-[#ed145b]"
                      />
                      <span>
                        Criar automaticamente contas no Portal dos Pais para novos encarregados e associar aos respetivos alunos
                      </span>
                    </label>
                  </div>
                );
              })()}
            </div>

            {/* Rodapé */}
            <div className="px-6 py-4 border-t border-[#eee0d6] bg-[#fff8f5] flex items-center justify-between gap-3 text-xs">
              <span className="text-[11px] text-[#5c3f42]">
                Duplicados existentes na base de dados são ignorados automaticamente.
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setExcelImportModalOpen(false)}
                  className="px-4 py-2 bg-white border border-[#eee0d6] text-[#5c3f42] rounded-xl font-bold cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={
                    excelCommitting ||
                    (excelSelectedStudentKeys.size === 0 &&
                      (!excelCreateGuardianAccounts || excelSelectedGuardianKeys.size === 0))
                  }
                  onClick={handleCommitExcelImport}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>
                    {excelCommitting
                      ? 'A cadastrar...'
                      : `Confirmar Cadastro (${excelSelectedStudentKeys.size + (excelCreateGuardianAccounts ? excelSelectedGuardianKeys.size : 0)})`}
                  </span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: IMPORTAR SISTEMA DE FACTURAÇÃO FACTPLUS */}
      {importFactPlusModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="import-factplus-modal-title"
          className="fixed inset-0 z-60 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
        >
          <div className="bg-white rounded-3xl max-w-4xl w-full max-h-[92vh] flex flex-col shadow-2xl border border-[#eee0d6] overflow-hidden">
            {/* Cabeçalho */}
            <div className="px-6 py-4 border-b border-[#eee0d6] flex items-center justify-between bg-[#fff8f5]">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-sky-100 text-[#00a6c0] flex items-center justify-center shrink-0">
                  <Upload className="w-4 h-4" />
                </div>
                <div>
                  <h3
                    id="import-factplus-modal-title"
                    className="font-bold text-sm text-[#211a14] font-['Quicksand']"
                  >
                    Importar Sistema de Facturação FactPlus
                  </h3>
                  <p className="text-[11px] text-[#5c3f42]">
                    Sincronize faturas diretamente da sua conta FactPlus ou carregue um ficheiro SAF-T (AO) / CSV exportado
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setImportFactPlusModalOpen(false)}
                className="p-1.5 text-[#8c6b6d] hover:text-[#211a14] cursor-pointer"
                aria-label="Fechar modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Corpo rolável */}
            <div className="p-6 space-y-4 overflow-y-auto flex-1 text-xs">
              {/* Abas de Origem */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setImportTab('online');
                    setImportError(null);
                  }}
                  className={`p-3 rounded-2xl border text-left transition-colors cursor-pointer ${
                    importTab === 'online'
                      ? 'border-[#00a6c0] bg-sky-50/70 text-[#211a14]'
                      : 'border-[#eee0d6] bg-white text-[#5c3f42] hover:bg-[#fff8f5]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold flex items-center gap-1.5">
                      <RefreshCw className="w-3.5 h-3.5 text-[#00a6c0]" />
                      <span>Sincronização Direta Online</span>
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${
                        factPlusStatus?.configured
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {factPlusStatus?.configured ? 'Ativa' : 'Pendente'}
                    </span>
                  </div>
                  <p className="text-[11px] text-[#5c3f42] mt-1">
                    Procura faturas, faturas-recibo e proformas emitidas na sua conta FactPlus.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setImportTab('file');
                    setImportError(null);
                  }}
                  className={`p-3 rounded-2xl border text-left transition-colors cursor-pointer ${
                    importTab === 'file'
                      ? 'border-[#ed145b] bg-pink-50/60 text-[#211a14]'
                      : 'border-[#eee0d6] bg-white text-[#5c3f42] hover:bg-[#fff8f5]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold flex items-center gap-1.5">
                      <FileSpreadsheet className="w-3.5 h-3.5 text-[#ed145b]" />
                      <span>Ficheiro FactPlus (SAF-T AO / CSV)</span>
                    </span>
                    <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-100 text-emerald-800">
                      Disponível
                    </span>
                  </div>
                  <p className="text-[11px] text-[#5c3f42] mt-1">
                    Importe o ficheiro XML (SAF-T Angola) ou CSV exportado do painel FactPlus.
                  </p>
                </button>
              </div>

              {/* Painel Aba 1: Sincronização Direta */}
              {importTab === 'online' && (
                <div className="p-4 rounded-2xl border border-[#eee0d6] bg-[#fff8f5] space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <p className="font-bold text-[#211a14]">Tipos de Documentos a Sincronizar</p>
                      <div className="flex flex-wrap gap-3 mt-1.5">
                        {(
                          [
                            { id: 'factura', label: 'Facturas (FT)' },
                            { id: 'factura-recibo', label: 'Facturas-Recibo (FR)' },
                            { id: 'proforma', label: 'Proformas (PP)' }
                          ] as const
                        ).map((dt) => (
                          <label key={dt.id} className="flex items-center gap-1.5 font-semibold text-[#5c3f42] cursor-pointer">
                            <input
                              type="checkbox"
                              checked={importDocTypes.includes(dt.id)}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setImportDocTypes((prev) => Array.from(new Set([...prev, dt.id])));
                                } else {
                                  setImportDocTypes((prev) => prev.filter((item) => item !== dt.id));
                                }
                              }}
                              className="accent-[#00a6c0]"
                            />
                            <span>{dt.label}</span>
                          </label>
                        ))}
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={importLoading || importDocTypes.length === 0}
                      onClick={handleFetchFactPlusOnline}
                      className="min-h-[40px] px-4 py-2 rounded-xl bg-[#00a6c0] hover:bg-cyan-700 text-white font-bold flex items-center justify-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-60"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${importLoading ? 'animate-spin' : ''}`} />
                      <span>{importLoading ? 'A procurar na FactPlus...' : 'Buscar Faturas da FactPlus'}</span>
                    </button>
                  </div>

                  {!factPlusStatus?.configured && (
                    <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px]">
                      <span>
                        A ligação online direta com a FactPlus ainda não está ativa no servidor. Pode importar agora mesmo usando um ficheiro exportado da FactPlus.
                      </span>
                      <button
                        type="button"
                        onClick={() => setImportTab('file')}
                        className="px-3 py-1.5 rounded-lg bg-amber-700 text-white font-bold whitespace-nowrap cursor-pointer shrink-0"
                      >
                        Usar Ficheiro SAF-T / CSV
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Painel Aba 2: Ficheiro SAF-T / CSV */}
              {importTab === 'file' && (
                <div className="p-4 rounded-2xl border border-[#eee0d6] bg-[#fff8f5] space-y-2.5">
                  <label className="flex flex-col sm:flex-row items-center justify-between gap-3 p-4 rounded-xl border-2 border-dashed border-[#e8d5c8] bg-white hover:border-[#ed145b] transition-colors cursor-pointer">
                    <div className="flex items-center gap-3">
                      <FileCode className="w-7 h-7 text-[#ed145b] shrink-0" />
                      <div>
                        <p className="font-bold text-[#211a14]">
                          {importFileName
                            ? `Ficheiro carregado: ${importFileName}`
                            : 'Selecionar ficheiro SAF-T (AO) .xml ou mapa .csv exportado da FactPlus'}
                        </p>
                        <p className="text-[11px] text-[#5c3f42]">
                          Suporta exportações SAF-T (AO 1.01_01) XML ou CSV/TSV da FactPlus (até 5 MB). Duplicados são ignorados automaticamente.
                        </p>
                      </div>
                    </div>
                    <span className="px-3.5 py-2 rounded-xl bg-[#ed145b] text-white font-bold text-xs shrink-0">
                      {importLoading ? 'A analisar...' : 'Escolher Ficheiro'}
                    </span>
                    <input
                      type="file"
                      accept=".xml,.csv,.txt"
                      onChange={handleFactPlusFileSelect}
                      className="sr-only"
                    />
                  </label>
                </div>
              )}

              {/* Avisos e Erros */}
              {importWarnings.length > 0 && (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 space-y-1 text-[11px]">
                  {importWarnings.map((w, idx) => (
                    <p key={idx} className="flex items-start gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-700" />
                      <span>{w}</span>
                    </p>
                  ))}
                </div>
              )}

              {importError && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 flex items-start gap-2 text-[11px]">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span className="font-semibold">{importError}</span>
                </div>
              )}

              {/* Pré-visualização dos Documentos Encontrados */}
              {importCandidates.length > 0 && (() => {
                const newCandidatesCount = importCandidates.filter((c) => !c.alreadyExists).length;
                const existingCount = importCandidates.length - newCandidatesCount;
                const q = importSearch.trim().toLowerCase();
                const visibleRows = importCandidates
                  .map((doc, idx) => ({ doc, idx, key: getImportCandidateKey(doc, idx) }))
                  .filter(({ doc }) => {
                    if (!q) return true;
                    return (
                      doc.invoiceNumber.toLowerCase().includes(q) ||
                      doc.guardianName.toLowerCase().includes(q) ||
                      doc.nif.includes(q) ||
                      doc.description.toLowerCase().includes(q)
                    );
                  });
                const selectedTotalAmount = importCandidates.reduce((sum, doc, idx) => {
                  const key = getImportCandidateKey(doc, idx);
                  if (!doc.alreadyExists && importSelectedKeys.has(key)) {
                    return sum + Number(doc.amount || 0);
                  }
                  return sum;
                }, 0);

                return (
                  <div className="space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-[#fff8f5] p-3 rounded-2xl border border-[#eee0d6]">
                      <div className="flex flex-wrap items-center gap-2 text-[11px]">
                        {importSourceLabel && (
                          <span className="px-2.5 py-1 rounded-lg bg-white border border-[#eee0d6] font-bold text-[#211a14]">
                            {importSourceLabel}
                          </span>
                        )}
                        <span className="px-2.5 py-1 rounded-lg bg-emerald-100 text-emerald-800 font-bold">
                          {newCandidatesCount} nova(s)
                        </span>
                        {existingCount > 0 && (
                          <span className="px-2.5 py-1 rounded-lg bg-stone-200 text-stone-700 font-bold">
                            {existingCount} já existente(s)
                          </span>
                        )}
                        <span className="font-bold text-[#00a6c0] tabular-nums">
                          Selecionadas: {importSelectedKeys.size} · Kz {selectedTotalAmount.toLocaleString('pt-PT')}
                        </span>
                      </div>

                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={importSearch}
                          onChange={(e) => setImportSearch(e.target.value)}
                          placeholder="Filtrar faturas..."
                          className="px-3 py-1.5 rounded-xl border border-[#eee0d6] bg-white text-xs focus:outline-none focus:border-[#00a6c0]"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            if (importSelectedKeys.size === newCandidatesCount) {
                              setImportSelectedKeys(new Set());
                            } else {
                              const all = new Set<string>();
                              importCandidates.forEach((doc, idx) => {
                                if (!doc.alreadyExists) all.add(getImportCandidateKey(doc, idx));
                              });
                              setImportSelectedKeys(all);
                            }
                          }}
                          className="px-2.5 py-1.5 rounded-xl bg-white border border-[#eee0d6] font-bold text-[11px] text-[#211a14] hover:bg-[#faebe1] cursor-pointer whitespace-nowrap"
                        >
                          {importSelectedKeys.size === newCandidatesCount ? 'Desmarcar Todas' : 'Selecionar Novas'}
                        </button>
                      </div>
                    </div>

                    <div className="border border-[#eee0d6] rounded-2xl overflow-hidden">
                      <div className="overflow-x-auto max-h-72 overflow-y-auto">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-[#fff8f5] border-b border-[#eee0d6] text-[#5c3f42] font-bold uppercase text-[10px] sticky top-0 z-10">
                            <tr>
                              <th className="p-2.5 w-8">Imp.</th>
                              <th className="p-2.5">Fatura & Data</th>
                              <th className="p-2.5">Cliente & NIF</th>
                              <th className="p-2.5">Associar Criança (Opcional)</th>
                              <th className="p-2.5 text-right">Valor</th>
                              <th className="p-2.5">Estado</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#eee0d6]">
                            {visibleRows.map(({ doc, key }) => {
                              const checked = !doc.alreadyExists && importSelectedKeys.has(key);
                              const currentStudentId = importStudentOverrides[key] ?? doc.matchedStudentId ?? '';
                              return (
                                <tr
                                  key={key}
                                  className={doc.alreadyExists ? 'bg-stone-50 opacity-60' : 'hover:bg-[#fff1e7]/60'}
                                >
                                  <td className="p-2.5">
                                    <input
                                      type="checkbox"
                                      disabled={doc.alreadyExists}
                                      checked={checked}
                                      onChange={(e) => {
                                        setImportSelectedKeys((prev) => {
                                          const next = new Set(prev);
                                          if (e.target.checked) next.add(key);
                                          else next.delete(key);
                                          return next;
                                        });
                                      }}
                                      className="accent-[#00a6c0]"
                                    />
                                  </td>
                                  <td className="p-2.5 whitespace-nowrap">
                                    <p className="font-mono font-bold text-[#211a14]">{doc.invoiceNumber}</p>
                                    <span className="text-[10px] text-[#5c3f42]">
                                      {doc.issueDate}
                                      {doc.factplusReference ? ` • Ref: ${doc.factplusReference}` : ''}
                                    </span>
                                  </td>
                                  <td className="p-2.5">
                                    <p className="font-bold text-[#211a14]">{doc.guardianName}</p>
                                    <span className="text-[10px] text-[#5c3f42] block truncate max-w-[200px]">
                                      NIF {doc.nif} • {doc.description}
                                    </span>
                                  </td>
                                  <td className="p-2.5">
                                    {studentsList.length > 0 ? (
                                      <select
                                        disabled={doc.alreadyExists}
                                        value={currentStudentId}
                                        onChange={(e) =>
                                          setImportStudentOverrides((prev) => ({
                                            ...prev,
                                            [key]: e.target.value
                                          }))
                                        }
                                        className="w-full max-w-[180px] p-1.5 rounded-lg border border-[#eee0d6] bg-white text-[11px]"
                                      >
                                        <option value="">-- Sem associação --</option>
                                        {studentsList.map((st) => (
                                          <option key={st.id} value={st.id}>
                                            {st.name} ({st.classroom_name})
                                          </option>
                                        ))}
                                      </select>
                                    ) : (
                                      <span className="text-[10px] text-[#8c6b6d]">{doc.studentName}</span>
                                    )}
                                  </td>
                                  <td className="p-2.5 text-right font-bold tabular-nums whitespace-nowrap text-[#211a14]">
                                    {doc.currency === 'AOA' ? 'Kz' : doc.currency}{' '}
                                    {Number(doc.amount || 0).toLocaleString('pt-PT')}
                                  </td>
                                  <td className="p-2.5 whitespace-nowrap">
                                    {doc.alreadyExists ? (
                                      <span className="px-2 py-0.5 rounded bg-stone-200 text-stone-700 font-bold text-[10px]">
                                        Já importada
                                      </span>
                                    ) : (
                                      <span
                                        className={`px-2 py-0.5 rounded font-bold text-[10px] ${
                                          doc.status === 'Liquidado'
                                            ? 'bg-emerald-100 text-emerald-800'
                                            : 'bg-amber-100 text-amber-800'
                                        }`}
                                      >
                                        {doc.status}
                                      </span>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>

                    <label className="flex items-center gap-2 text-xs font-semibold text-[#5c3f42] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={importNotifyParents}
                        onChange={(e) => setImportNotifyParents(e.target.checked)}
                        className="accent-[#ed145b]"
                      />
                      <span>Enviar notificação aos encarregados associados para as novas faturas importadas</span>
                    </label>
                  </div>
                );
              })()}
            </div>

            {/* Rodapé */}
            <div className="px-6 py-4 border-t border-[#eee0d6] bg-[#fff8f5] flex items-center justify-between gap-3 text-xs">
              <span className="text-[11px] text-[#5c3f42]">
                Todas as faturas importadas mantêm a referência fiscal FactPlus e ficam disponíveis no Histórico e SAF-T (AO).
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setImportFactPlusModalOpen(false)}
                  className="px-4 py-2 bg-white border border-[#eee0d6] text-[#5c3f42] rounded-xl font-bold cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={importCommitting || importSelectedKeys.size === 0}
                  onClick={handleCommitFactPlusImport}
                  className="px-4 py-2 bg-[#ed145b] hover:bg-pink-600 text-white rounded-xl font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>
                    {importCommitting
                      ? 'A importar...'
                      : `Importar (${importSelectedKeys.size})`}
                  </span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: ZERAR BANCO DE DADOS */}
      {resetDbModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="reset-db-modal-title"
          className="fixed inset-0 z-60 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
        >
          <div className="bg-white rounded-3xl max-w-lg w-full p-6 space-y-4 shadow-2xl border border-rose-200">
            <div className="flex items-start justify-between gap-3 pb-3 border-b border-[#eee0d6]">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-rose-100 text-rose-600 flex items-center justify-center shrink-0">
                  <Trash2 className="w-4 h-4" />
                </div>
                <div>
                  <h3 id="reset-db-modal-title" className="font-bold text-sm text-[#211a14] font-['Quicksand']">
                    Zerar Banco de Dados (Irreversível)
                  </h3>
                  <p className="text-[11px] text-[#5c3f42]">
                    Selecione o alcance da limpeza e valide com a sua palavra-passe atual.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setResetDbModalOpen(false)}
                className="p-1 text-[#8c6b6d] hover:text-[#211a14] cursor-pointer"
                aria-label="Fechar"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleResetDatabase} className="space-y-4 text-xs">
              <div className="space-y-2">
                <span className="font-bold text-[#5c3f42] block">1. Escolha o que pretende apagar</span>

                <label className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer ${
                  resetDbScope === 'all_except_self' ? 'border-rose-400 bg-rose-50/70' : 'border-[#eee0d6] bg-[#fff8f5]'
                }`}>
                  <input
                    type="radio"
                    name="resetDbScope"
                    value="all_except_self"
                    checked={resetDbScope === 'all_except_self'}
                    onChange={() => setResetDbScope('all_except_self')}
                    className="mt-0.5 accent-rose-600"
                  />
                  <div>
                    <p className="font-bold text-[#211a14]">Tudo exceto a minha conta atual (Recomendado)</p>
                    <p className="text-[11px] text-[#5c3f42]">
                      Apaga todas as turmas, crianças, encarregados, faturas, despesas, chamadas e equipa, mantendo apenas o seu acesso atual.
                    </p>
                  </div>
                </label>

                <label className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer ${
                  resetDbScope === 'operational' ? 'border-rose-400 bg-rose-50/70' : 'border-[#eee0d6] bg-[#fff8f5]'
                }`}>
                  <input
                    type="radio"
                    name="resetDbScope"
                    value="operational"
                    checked={resetDbScope === 'operational'}
                    onChange={() => setResetDbScope('operational')}
                    className="mt-0.5 accent-rose-600"
                  />
                  <div>
                    <p className="font-bold text-[#211a14]">Apenas dados operacionais e crianças</p>
                    <p className="text-[11px] text-[#5c3f42]">
                      Remove alunos, faturas, despesas, chamadas e circulares, mas mantém turmas (lotação volta a 0) e contas de utilizadores.
                    </p>
                  </div>
                </label>

                <label className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer ${
                  resetDbScope === 'full_wipe' ? 'border-rose-400 bg-rose-50/70' : 'border-[#eee0d6] bg-[#fff8f5]'
                }`}>
                  <input
                    type="radio"
                    name="resetDbScope"
                    value="full_wipe"
                    checked={resetDbScope === 'full_wipe'}
                    onChange={() => setResetDbScope('full_wipe')}
                    className="mt-0.5 accent-rose-600"
                  />
                  <div>
                    <p className="font-bold text-[#211a14]">Limpeza total (incluindo todos os utilizadores)</p>
                    <p className="text-[11px] text-[#5c3f42]">
                      Zera todas as tabelas sem exceção. A sua sessão será encerrada para criar uma nova conta inicial de Direcção Geral.
                    </p>
                  </div>
                </label>
              </div>

              <div className="space-y-3">
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">
                    2. Palavra-passe atual ({currentUser.email}) *
                  </label>
                  <input
                    type="password"
                    required
                    value={resetDbPassword}
                    onChange={(e) => setResetDbPassword(e.target.value)}
                    placeholder="Introduza a sua palavra-passe atual"
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-white"
                  />
                </div>

                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">
                    3. Escreva <strong className="text-rose-600">ZERAR</strong> para confirmar *
                  </label>
                  <input
                    type="text"
                    required
                    value={resetDbConfirmText}
                    onChange={(e) => setResetDbConfirmText(e.target.value)}
                    placeholder="ZERAR"
                    className="w-full p-2.5 rounded-xl border border-rose-200 bg-rose-50/40 font-mono font-bold uppercase tracking-wider"
                  />
                </div>
              </div>

              {resetDbError && (
                <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-[11px] font-semibold flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
                  <span>{resetDbError}</span>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#eee0d6]">
                <button
                  type="button"
                  onClick={() => setResetDbModalOpen(false)}
                  disabled={resettingDb}
                  className="px-4 py-2 rounded-xl bg-[#faebe1] text-[#5c3f42] font-bold hover:bg-[#f4e6db] cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={
                    resettingDb ||
                    resetDbConfirmText.trim().toUpperCase() !== 'ZERAR' ||
                    !resetDbPassword
                  }
                  className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{resettingDb ? 'A zerar banco...' : 'Confirmar e Zerar Dados'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: ELIMINAR TURMA */}
      {deleteClassTarget && (() => {
        const affectedStudents = studentsList.filter(
          (s) => s.classroom_id === deleteClassTarget.id || s.classroom_name === deleteClassTarget.name
        );
        const otherGroupedClasses = groupClassroomsByType<DbClassroom>(
          classesList.filter((c) => c.id !== deleteClassTarget.id)
        );
        const hasOtherClasses = otherGroupedClasses.some((g) => g.items.length > 0);
        return (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-class-modal-title"
            className="fixed inset-0 z-60 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
          >
            <div className="bg-white rounded-3xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-rose-200">
              <div className="flex items-start justify-between gap-3 pb-3 border-b border-[#eee0d6]">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-rose-100 text-rose-600 flex items-center justify-center shrink-0">
                    <Trash2 className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 id="delete-class-modal-title" className="font-bold text-sm text-[#211a14] font-['Quicksand']">
                      Eliminar Turma
                    </h3>
                    <p className="text-[11px] text-[#5c3f42]">
                      {deleteClassTarget.name} · {deleteClassTarget.cycle}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setDeleteClassTarget(null)}
                  className="p-1 text-[#8c6b6d] hover:text-[#211a14] cursor-pointer"
                  aria-label="Fechar"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <form onSubmit={handleDeleteClassroom} className="space-y-4 text-xs">
                {affectedStudents.length === 0 ? (
                  <p className="text-[#5c3f42] leading-relaxed">
                    Tem a certeza de que pretende eliminar permanentemente a turma{' '}
                    <strong className="text-[#211a14]">{deleteClassTarget.name}</strong>? Esta turma não tem crianças matriculadas no momento.
                  </p>
                ) : (
                  <div className="space-y-3">
                    <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 text-[11px] leading-relaxed">
                      Esta turma tem <strong>{affectedStudents.length}</strong> criança
                      {affectedStudents.length === 1 ? '' : 's'} matriculada
                      {affectedStudents.length === 1 ? '' : 's'}. Escolha o destino antes de eliminar:
                    </div>

                    <label
                      className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer ${
                        deleteClassStudentMode === 'unassign'
                          ? 'border-rose-400 bg-rose-50/70'
                          : 'border-[#eee0d6] bg-[#fff8f5]'
                      }`}
                    >
                      <input
                        type="radio"
                        name="deleteClassStudentMode"
                        checked={deleteClassStudentMode === 'unassign'}
                        onChange={() => setDeleteClassStudentMode('unassign')}
                        className="mt-0.5 accent-rose-600"
                      />
                      <div>
                        <p className="font-bold text-[#211a14]">Deixar alunos com turma "A definir"</p>
                        <p className="text-[11px] text-[#5c3f42]">
                          As fichas das crianças são preservadas e poderão ser associadas a outra turma mais tarde.
                        </p>
                      </div>
                    </label>

                    {hasOtherClasses && (
                      <div
                        className={`p-3 rounded-xl border space-y-2 ${
                          deleteClassStudentMode === 'move'
                            ? 'border-rose-400 bg-rose-50/70'
                            : 'border-[#eee0d6] bg-[#fff8f5]'
                        }`}
                      >
                        <label className="flex items-start gap-2.5 cursor-pointer">
                          <input
                            type="radio"
                            name="deleteClassStudentMode"
                            checked={deleteClassStudentMode === 'move'}
                            onChange={() => setDeleteClassStudentMode('move')}
                            className="mt-0.5 accent-rose-600"
                          />
                          <div>
                            <p className="font-bold text-[#211a14]">Transferir alunos para outra turma</p>
                            <p className="text-[11px] text-[#5c3f42]">
                              Move todas as {affectedStudents.length} crianças para a turma selecionada abaixo.
                            </p>
                          </div>
                        </label>

                        {deleteClassStudentMode === 'move' && (
                          <select
                            value={deleteClassMoveTargetId}
                            onChange={(e) => setDeleteClassMoveTargetId(e.target.value)}
                            className="w-full p-2 rounded-xl border border-[#eee0d6] bg-white font-semibold text-[#211a14]"
                          >
                            {otherGroupedClasses.map((group) => (
                              <optgroup key={group.label} label={group.label}>
                                {group.items.map((c) => (
                                  <option key={c.id} value={c.id}>
                                    {c.name} ({c.enrolled}/{c.capacity})
                                  </option>
                                ))}
                              </optgroup>
                            ))}
                          </select>
                        )}
                      </div>
                    )}
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#eee0d6]">
                  <button
                    type="button"
                    onClick={() => setDeleteClassTarget(null)}
                    disabled={deletingClass}
                    className="px-4 py-2 rounded-xl bg-[#faebe1] text-[#5c3f42] font-bold hover:bg-[#f4e6db] cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={
                      deletingClass ||
                      (affectedStudents.length > 0 &&
                        deleteClassStudentMode === 'move' &&
                        !deleteClassMoveTargetId)
                    }
                    className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{deletingClass ? 'A eliminar...' : 'Eliminar Turma'}</span>
                  </button>
                </div>
              </form>
            </div>
          </div>
        );
      })()}

      <BatchEnrollByClassModal
        open={batchStudentModalOpen}
        onClose={() => setBatchStudentModalOpen(false)}
        authToken={authToken}
        classrooms={classesList}
        initialClassroomId={batchStudentInitialClassId}
        onEnrolled={(result) => {
          setStudentsList((prev) => [...prev, ...result.students]);
          if (result.classroomName && result.classroomName !== 'A definir') {
            setClassesList((prev) =>
              prev.map((c) =>
                c.name === result.classroomName
                  ? { ...c, enrolled: (c.enrolled || 0) + result.createdCount }
                  : c
              )
            );
          }
          showToast(
            `${result.createdCount} criança(s) matriculada(s) em massa na turma "${result.classroomName}"${
              result.skippedCount > 0 ? ` (${result.skippedCount} ignorada(s) por duplicado)` : ''
            }!`
          );
        }}
      />
    </div>
  );
}
