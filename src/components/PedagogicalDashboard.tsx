import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  AlertCircle,
  ArrowLeft,
  Baby,
  BookOpen,
  Calendar,
  CheckCircle2,
  ClipboardCheck,
  Download,
  FileText,
  GraduationCap,
  Heart,
  Paperclip,
  Pencil,
  Phone,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
  Trash2,
  Upload,
  Users,
  X
} from 'lucide-react';
import {
  AnnouncementAttachmentPayload,
  AuthUser,
  DbAnnouncement,
  DbAttendanceRecord,
  DbChildObservation,
  DbClassroom,
  DbLessonPlan,
  DbPedagogicalIncident,
  DbStaffMember,
  DbStudent,
  GUARDIAN_RELATIONSHIP_OPTIONS,
  portalApi
} from '../lib/api';
import { formatEducatorName } from '../utils/formatters';
import {
  ClassroomSortMode,
  ClassroomTypeKey,
  groupClassroomsByType,
  sortClassroomsByTypeAndName
} from '../utils/classroomSort';
import BatchEnrollByClassModal from './BatchEnrollByClassModal';

interface PedagogicalDashboardProps {
  authToken: string;
  currentUser: AuthUser;
  onClose?: () => void;
  headerPortalTarget?: HTMLElement | null;
}

type PedagogicalSection =
  | 'overview'
  | 'classes'
  | 'supervision'
  | 'lessons'
  | 'incidents'
  | 'announcements';

function formatAuthorLabel(name: string): string {
  if (!name) return 'Direcção Pedagógica';
  if (/direc[çc][ãa]o|coordena[çc][ãa]o|spo/i.test(name)) return name;
  return formatEducatorName(name);
}

export default function PedagogicalDashboard({
  authToken,
  currentUser,
  onClose,
  headerPortalTarget
}: PedagogicalDashboardProps) {
  const [activeSection, setActiveSection] = useState<PedagogicalSection>('overview');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedClassroomFilter, setSelectedClassroomFilter] = useState<string>('todas');
  const [classTypeFilter, setClassTypeFilter] = useState<'todos' | ClassroomTypeKey>('todos');
  const [classSortMode, setClassSortMode] = useState<ClassroomSortMode>('type_alpha');

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [classrooms, setClassrooms] = useState<DbClassroom[]>([]);
  const [students, setStudents] = useState<DbStudent[]>([]);
  const [educators, setEducators] = useState<DbStaffMember[]>([]);
  const [attendanceRecords, setAttendanceRecords] = useState<DbAttendanceRecord[]>([]);
  const [observations, setObservations] = useState<DbChildObservation[]>([]);
  const [lessonPlans, setLessonPlans] = useState<DbLessonPlan[]>([]);
  const [incidents, setIncidents] = useState<DbPedagogicalIncident[]>([]);
  const [announcements, setAnnouncements] = useState<DbAnnouncement[]>([]);

  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  };

  // Modals
  const [addClassModalOpen, setAddClassModalOpen] = useState(false);
  const [addStudentModalOpen, setAddStudentModalOpen] = useState(false);
  const [batchStudentModalOpen, setBatchStudentModalOpen] = useState(false);
  const [batchStudentInitialClassId, setBatchStudentInitialClassId] = useState<string>('');
  const [newLessonModalOpen, setNewLessonModalOpen] = useState(false);
  const [newIncidentModalOpen, setNewIncidentModalOpen] = useState(false);
  const [commsModalOpen, setCommsModalOpen] = useState(false);
  const [deleteClassTarget, setDeleteClassTarget] = useState<DbClassroom | null>(null);
  const [deleteClassStudentMode, setDeleteClassStudentMode] = useState<'unassign' | 'move'>('unassign');
  const [deleteClassMoveTargetId, setDeleteClassMoveTargetId] = useState<string>('');
  const [deletingClass, setDeletingClass] = useState(false);

  // Classroom Form
  const [className, setClassName] = useState('');
  const [classCycle, setClassCycle] = useState('Berçário (4 meses a 1 ano)');
  const [classCapacity, setClassCapacity] = useState(18);
  const [classLeadTeacher, setClassLeadTeacher] = useState('');
  const [classRoom, setClassRoom] = useState('');

  // Student Form
  const [studentName, setStudentName] = useState('');
  const [studentClassroom, setStudentClassroom] = useState('');
  const [studentAge, setStudentAge] = useState('');
  const [studentResponsible, setStudentResponsible] = useState('');
  const [studentGuardianRelationship, setStudentGuardianRelationship] = useState('');
  const [studentGuardianPhone, setStudentGuardianPhone] = useState('');
  const [studentGuardianEmail, setStudentGuardianEmail] = useState('');
  const [studentAllergies, setStudentAllergies] = useState('');

  // Edit Student Form
  const [editStudentTarget, setEditStudentTarget] = useState<DbStudent | null>(null);
  const [editStudentName, setEditStudentName] = useState('');
  const [editStudentClassroom, setEditStudentClassroom] = useState('');
  const [editStudentAge, setEditStudentAge] = useState('');
  const [editStudentResponsible, setEditStudentResponsible] = useState('');
  const [editStudentGuardianRelationship, setEditStudentGuardianRelationship] = useState('');
  const [editStudentGuardianPhone, setEditStudentGuardianPhone] = useState('');
  const [editStudentGuardianEmail, setEditStudentGuardianEmail] = useState('');
  const [editStudentAllergies, setEditStudentAllergies] = useState('');

  // Lesson Plan Form
  const [lessonClassroom, setLessonClassroom] = useState('');
  const [lessonSubject, setLessonSubject] = useState('Coordenação & Estímulo Sensorial');
  const [lessonTitle, setLessonTitle] = useState('');
  const [lessonDate, setLessonDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [lessonTimeSlot, setLessonTimeSlot] = useState('09:30 - 10:30');
  const [lessonRoom, setLessonRoom] = useState('');
  const [lessonSummary, setLessonSummary] = useState('');

  // Incident / SPO Form
  const [incStudentName, setIncStudentName] = useState('');
  const [incType, setIncType] = useState<'Mérito Positivo' | 'Apoio Socioemocional'>('Apoio Socioemocional');
  const [incTitle, setIncTitle] = useState('');
  const [incDescription, setIncDescription] = useState('');
  const [incSpoReferral, setIncSpoReferral] = useState(true);
  const [incNotifyFamily, setIncNotifyFamily] = useState(true);
  const [incNote, setIncNote] = useState('');

  // Pedagogical Announcement Form
  const [annTitle, setAnnTitle] = useState('');
  const [annContent, setAnnContent] = useState('');
  const [annTarget, setAnnTarget] = useState<'todos' | 'pais' | 'educadoras'>('educadoras');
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
      const data = await portalApi.getPedagogicalOverview(authToken);
      const sortedClasses = sortClassroomsByTypeAndName(data.classrooms, 'type_alpha');
      setClassrooms(sortedClasses);
      setStudents(data.students);
      setEducators(data.educators);
      setAttendanceRecords(data.attendanceRecords);
      setObservations(data.observations);
      setLessonPlans(data.lessonPlans);
      setIncidents(data.incidents);
      setAnnouncements(data.announcements);

      if (sortedClasses.length > 0) {
        setStudentClassroom((prev) => prev || sortedClasses[0].name);
        setLessonClassroom((prev) => prev || sortedClasses[0].name);
      }
      if (data.students.length > 0) {
        setIncStudentName((prev) => prev || data.students[0].name);
      }
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : 'Erro ao carregar dados da Direcção Pedagógica.'
      );
    } finally {
      setLoading(false);
    }
  }, [authToken]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const metrics = useMemo(() => {
    const totalStudents = students.length;
    const totalCapacity = classrooms.reduce((acc, c) => acc + (c.capacity || 0), 0);
    const occupancyPct = totalCapacity > 0 ? Math.round((totalStudents / totalCapacity) * 100) : 0;
    const presentToday = attendanceRecords.filter((a) => a.status === 'Presente').length;
    const activeEducators = educators.filter((e) => e.role === 'educador' && e.status === 'Ativo').length;
    const spoCount = incidents.filter((i) => i.spo_referral).length;
    return {
      totalStudents,
      totalCapacity,
      occupancyPct,
      presentToday,
      activeEducators,
      spoCount
    };
  }, [students, classrooms, attendanceRecords, educators, incidents]);

  const groupedAllClassrooms = useMemo(
    () => groupClassroomsByType(classrooms),
    [classrooms]
  );

  const filteredClasses = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = classrooms.filter((c) => {
      if (selectedClassroomFilter !== 'todas' && c.name !== selectedClassroomFilter) return false;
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
  }, [classrooms, groupedAllClassrooms, selectedClassroomFilter, classTypeFilter, classSortMode, searchQuery]);

  const groupedFilteredClasses = useMemo(
    () => groupClassroomsByType(filteredClasses),
    [filteredClasses]
  );

  const filteredStudents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return students.filter((s) => {
      if (selectedClassroomFilter !== 'todas' && s.classroom_name !== selectedClassroomFilter) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.classroom_name.toLowerCase().includes(q) ||
        s.responsible_name.toLowerCase().includes(q) ||
        (s.guardian_relationship || '').toLowerCase().includes(q) ||
        (s.guardian_phone || '').toLowerCase().includes(q) ||
        s.teacher_name.toLowerCase().includes(q)
      );
    });
  }, [students, selectedClassroomFilter, searchQuery]);

  const filteredObservations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return observations.filter((o) => {
      if (selectedClassroomFilter !== 'todas' && o.classroom_name !== selectedClassroomFilter) return false;
      if (!q) return true;
      return (
        o.student_name.toLowerCase().includes(q) ||
        o.classroom_name.toLowerCase().includes(q) ||
        o.text.toLowerCase().includes(q) ||
        o.category.toLowerCase().includes(q)
      );
    });
  }, [observations, selectedClassroomFilter, searchQuery]);

  const filteredAttendance = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return attendanceRecords.filter((a) => {
      if (selectedClassroomFilter !== 'todas' && a.classroom_name !== selectedClassroomFilter) return false;
      if (!q) return true;
      return a.student_name.toLowerCase().includes(q) || a.classroom_name.toLowerCase().includes(q);
    });
  }, [attendanceRecords, selectedClassroomFilter, searchQuery]);

  const filteredLessons = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return lessonPlans.filter((l) => {
      if (selectedClassroomFilter !== 'todas' && l.classroom_name !== selectedClassroomFilter) return false;
      if (!q) return true;
      return (
        l.title.toLowerCase().includes(q) ||
        l.subject.toLowerCase().includes(q) ||
        l.classroom_name.toLowerCase().includes(q)
      );
    });
  }, [lessonPlans, selectedClassroomFilter, searchQuery]);

  const filteredIncidents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return incidents;
    return incidents.filter(
      (i) =>
        i.student_name.toLowerCase().includes(q) ||
        i.title.toLowerCase().includes(q) ||
        i.description.toLowerCase().includes(q)
    );
  }, [incidents, searchQuery]);

  // Handlers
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
      setClassrooms((prev) => sortClassroomsByTypeAndName([...prev, classroom], 'type_alpha'));
      if (!studentClassroom) setStudentClassroom(classroom.name);
      if (!lessonClassroom) setLessonClassroom(classroom.name);
      setClassName('');
      setClassLeadTeacher('');
      setClassRoom('');
      setAddClassModalOpen(false);
      showToast(`Turma "${classroom.name}" criada com sucesso!`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao criar turma.');
    } finally {
      setSubmitting(false);
    }
  };

  const openDeleteClassModal = (cls: DbClassroom) => {
    const otherClasses = sortClassroomsByTypeAndName<DbClassroom>(
      classrooms.filter((c) => c.id !== cls.id),
      'type_alpha'
    );
    setDeleteClassTarget(cls);
    setDeleteClassStudentMode('unassign');
    setDeleteClassMoveTargetId(otherClasses[0]?.id || '');
  };

  const handleDeleteClassroom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deleteClassTarget) return;

    const enrolledStudentsCount = students.filter(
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

      setClassrooms((prev) =>
        sortClassroomsByTypeAndName(
          prev
            .filter((c) => c.id !== deleteClassTarget.id)
            .map((c) => (res.targetClassroom && c.id === res.targetClassroom.id ? res.targetClassroom : c)),
          'type_alpha'
        )
      );

      setStudents((prev) =>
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

      if (selectedClassroomFilter === deleteClassTarget.name) {
        setSelectedClassroomFilter('todas');
      }
      if (studentClassroom === deleteClassTarget.name) {
        setStudentClassroom('');
      }
      if (lessonClassroom === deleteClassTarget.name) {
        setLessonClassroom('');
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
      setStudents((prev) => [...prev, student]);
      setClassrooms((prev) =>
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
      showToast(`Criança "${student.name}" matriculada na turma ${student.classroom_name}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao matricular criança.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenEditStudent = (st: DbStudent) => {
    setEditStudentTarget(st);
    setEditStudentName(st.name);
    setEditStudentClassroom(st.classroom_name === 'A definir' ? '' : st.classroom_name);
    setEditStudentAge(st.age === 'Não informada' ? '' : st.age);
    setEditStudentResponsible(st.responsible_name === 'A definir' ? '' : st.responsible_name);
    setEditStudentGuardianRelationship(st.guardian_relationship || '');
    setEditStudentGuardianPhone(st.guardian_phone || '');
    setEditStudentGuardianEmail('');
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
      showToast(err instanceof Error ? err.message : 'Erro ao atualizar criança.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateLessonPlan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lessonTitle.trim() || !lessonSummary.trim()) return;
    setSubmitting(true);
    try {
      const { lesson } = await portalApi.createLessonPlan(authToken, {
        classroomName: lessonClassroom || classrooms[0]?.name || 'Geral',
        subject: lessonSubject.trim(),
        title: lessonTitle.trim(),
        lessonDate,
        timeSlot: lessonTimeSlot,
        room: lessonRoom.trim() || 'Sala de Atividades',
        summary: lessonSummary.trim()
      });
      setLessonPlans((prev) => [lesson, ...prev]);
      setLessonTitle('');
      setLessonSummary('');
      setNewLessonModalOpen(false);
      showToast('Plano curricular publicado para a equipa pedagógica.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao publicar plano curricular.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateIncident = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!incStudentName.trim() || !incTitle.trim() || !incDescription.trim()) return;
    setSubmitting(true);
    try {
      const { incident } = await portalApi.createIncident(authToken, {
        studentName: incStudentName.trim(),
        type: incType,
        title: incTitle.trim(),
        description: incDescription.trim(),
        spoReferral: incSpoReferral,
        notifiedFamily: incNotifyFamily,
        teacherNote: incNote.trim() || undefined
      });
      setIncidents((prev) => [incident, ...prev]);
      setIncTitle('');
      setIncDescription('');
      setIncNote('');
      setNewIncidentModalOpen(false);
      showToast('Registo pedagógico / acompanhamento SPO guardado.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao gravar registo pedagógico.');
    } finally {
      setSubmitting(false);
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
      setAnnAttachmentError('Formato não suportado. Utilize PDF, Word, TXT ou imagem.');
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
      if (!result.startsWith('data:')) return;
      setAnnAttachment({
        name: file.name,
        type: resolvedType,
        size: file.size,
        dataUrl: result
      });
      if (!annTitle.trim()) {
        setAnnTitle(file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim());
      }
    };
    reader.readAsDataURL(file);
  };

  const handleCreateAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!annTitle.trim() || (!annContent.trim() && !annAttachment)) return;
    setSubmitting(true);
    try {
      const { announcement } = await portalApi.createAnnouncement(authToken, {
        title: annTitle.trim(),
        content: annContent.trim(),
        channels: annChannels.length > 0 ? annChannels : ['App Push'],
        target: annTarget,
        priority: annPriority,
        authorizationsRequired: annAuthReq,
        attachment: annAttachment
      });
      setAnnouncements((prev) => [announcement, ...prev]);
      setAnnTitle('');
      setAnnContent('');
      setAnnAttachment(null);
      setAnnAttachmentError(null);
      setCommsModalOpen(false);
      showToast(`Circular pedagógica "${announcement.title}" publicada!`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao publicar circular pedagógica.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDownloadAttachment = async (ann: DbAnnouncement) => {
    setDownloadingAnnId(ann.id);
    try {
      await portalApi.downloadAnnouncementAttachment(authToken, ann.id, ann.attachment_name);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Erro ao descarregar documento.');
    } finally {
      setDownloadingAnnId(null);
    }
  };

  const toggleChannel = (ch: string) => {
    setAnnChannels((prev) => (prev.includes(ch) ? prev.filter((c) => c !== ch) : [...prev, ch]));
  };

  const sectionMeta: Record<PedagogicalSection, { label: string; subtitle: string }> = {
    overview: {
      label: 'Visão Pedagógica',
      subtitle: 'Acompanhamento curricular, assiduidade e equipa de educadoras (Tias)'
    },
    classes: {
      label: 'Turmas & Matrículas',
      subtitle: 'Organização de salas, faixas etárias, alergias e fichas pedagógicas'
    },
    supervision: {
      label: 'Supervisão & Rotinas',
      subtitle: 'Monitorização de presenças e observações diárias das Educadoras'
    },
    lessons: {
      label: 'Planos Curriculares',
      subtitle: 'Planeamento lúdico semanal e atividades por sala'
    },
    incidents: {
      label: 'Ocorrências & SPO',
      subtitle: 'Méritos positivos, desenvolvimento socioemocional e encaminhamento SPO'
    },
    announcements: {
      label: 'Circulares Pedagógicas',
      subtitle: 'Avisos curriculares para Educadoras (Tias) e Encarregados'
    }
  };

  const toolbarControls = (
    <>
      <div className="flex items-center gap-2 text-xs min-w-0">
        <span className="font-bold text-[#00a6c0] whitespace-nowrap">Direcção Pedagógica</span>
        <span className="text-[#c9b4a8]" aria-hidden="true">/</span>
        <span className="font-extrabold text-[#211a14] whitespace-nowrap truncate">
          {sectionMeta[activeSection].label}
        </span>
      </div>

      <div className="flex items-center gap-2 flex-1 md:justify-end flex-wrap">
        {classrooms.length > 0 && (
          <select
            value={selectedClassroomFilter}
            onChange={(e) => setSelectedClassroomFilter(e.target.value)}
            aria-label="Filtrar por turma"
            className="px-2.5 py-1.5 rounded-xl bg-sky-50 border border-sky-200 text-sky-900 text-xs font-bold focus:outline-none cursor-pointer"
          >
            <option value="todas">Todas as Turmas ({classrooms.length})</option>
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
        )}

        <div className="flex-1 max-w-xs min-w-[180px]">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[#8c6b6d] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Pesquisar criança, Tia, plano..."
              className="w-full pl-8 pr-7 py-1.5 text-xs rounded-xl bg-[#fff8f5] border border-[#eee0d6] focus:bg-white focus:border-[#00a6c0] focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-[#8c6b6d] cursor-pointer"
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
          className="px-2.5 py-1.5 rounded-xl bg-[#faebe1] hover:bg-[#eee0d6] text-[#5c3f42] text-xs font-bold flex items-center gap-1.5 cursor-pointer shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-[#00a6c0]' : ''}`} />
          <span className="hidden sm:inline">Atualizar</span>
        </button>
      </div>
    </>
  );

  return (
    <div
      role="region"
      aria-label="Painel da Direcção Pedagógica"
      className="bg-[#fff8f5] text-[#211a14] w-full flex-1 flex flex-col overflow-hidden font-['Nunito_Sans'] antialiased min-h-0"
    >
      {headerPortalTarget && createPortal(toolbarControls, headerPortalTarget)}

      {headerPortalTarget === undefined && (
        <header className="bg-white border-b border-[#eee0d6] px-4 sm:px-6 py-3 flex flex-col md:flex-row md:items-center justify-between gap-3 shrink-0 z-20">
          {toolbarControls}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-xl text-[#5c3f42] hover:bg-[#faebe1] flex items-center gap-1.5 text-xs font-bold cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4 text-[#00a6c0]" />
              <span>Voltar</span>
            </button>
          )}
        </header>
      )}

      <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">
        <nav
          className="w-full md:w-64 lg:w-[260px] bg-white text-[#5c3f42] p-3 sm:p-4 flex md:flex-col justify-between shrink-0 overflow-x-auto md:overflow-y-auto border-b md:border-b-0 md:border-r border-[#eee0d6]"
          aria-label="Módulos da Direcção Pedagógica"
        >
          <div className="flex md:flex-col gap-1 w-full">
            <span className="text-[11px] font-bold text-[#00a6c0] px-3 py-1.5 hidden md:block uppercase tracking-wider">
              Direcção Pedagógica
            </span>

            {[
              { id: 'overview', label: 'Visão Pedagógica', icon: Activity, count: null },
              { id: 'classes', label: 'Turmas & Matrículas', icon: GraduationCap, count: metrics.totalStudents },
              { id: 'supervision', label: 'Supervisão & Rotinas', icon: ClipboardCheck, count: observations.length },
              { id: 'lessons', label: 'Planos Curriculares', icon: BookOpen, count: lessonPlans.length },
              { id: 'incidents', label: 'Ocorrências & SPO', icon: ShieldAlert, count: metrics.spoCount > 0 ? metrics.spoCount : incidents.length },
              { id: 'announcements', label: 'Circulares Pedagógicas', icon: Send, count: announcements.length }
            ].map((item) => {
              const Icon = item.icon;
              const isActive = activeSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveSection(item.id as PedagogicalSection)}
                  className={`min-h-[40px] md:w-full px-3 py-2 rounded-lg text-xs font-bold flex items-center justify-between gap-2.5 transition-colors text-left whitespace-nowrap shrink-0 cursor-pointer ${
                    isActive
                      ? 'bg-[#00a6c0] text-white'
                      : 'text-[#5c3f42] hover:bg-sky-50 hover:text-[#211a14]'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.count !== null && (
                    <span className={`text-[11px] font-bold tabular-nums shrink-0 ${isActive ? 'text-white/90' : 'text-[#8c6b6d]'}`}>
                      {item.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="pt-4 mt-4 border-t border-[#eee0d6] hidden md:block space-y-2 px-2">
            <div className="flex items-center justify-between text-xs">
              <span className="text-[#8c6b6d]">Educadoras Ativas</span>
              <span className="font-bold tabular-nums text-[#211a14]">{metrics.activeEducators}</span>
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="text-[#8c6b6d]">Ocupação Salas</span>
              <span className="font-bold tabular-nums text-[#00a6c0]">{metrics.occupancyPct}%</span>
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="text-[#8c6b6d]">Presenças Hoje</span>
              <span className="font-bold tabular-nums text-emerald-700">{metrics.presentToday}</span>
            </div>
            <p className="text-[10px] text-[#8c6b6d] pt-1 leading-snug">
              Âmbito exclusivo pedagógico e curricular. Finanças e acessos ficam na Direcção Geral.
            </p>
          </div>
        </nav>

        <main className="flex-1 min-h-0 p-4 sm:p-6 lg:p-8 overflow-y-auto bg-[#fff8f5]" tabIndex={-1}>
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
              <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
                  <span>{loadError}</span>
                </div>
                <button
                  type="button"
                  onClick={loadOverview}
                  className="px-3 py-1 rounded-lg bg-rose-600 text-white font-bold cursor-pointer"
                >
                  Tentar Novamente
                </button>
              </div>
            )}

            {/* OVERVIEW */}
            {activeSection === 'overview' && (
              <div className="space-y-6">
                <div className="bg-white rounded-3xl p-5 sm:p-6 border border-[#eee0d6] shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-sky-50 text-[#00a6c0] border border-sky-200">
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>Coordenação Curricular & Desenvolvimento Infantil</span>
                    </span>
                    <h2 className="text-xl sm:text-2xl font-extrabold font-['Quicksand'] text-[#211a14]">
                      Bem-vinda à Direcção Pedagógica, {currentUser.name}
                    </h2>
                    <p className="text-xs text-[#5c3f42]">
                      Supervisão das turmas, acompanhamento qualitativo das Tias, planos curriculares e apoio socioemocional (SPO).
                    </p>
                  </div>

                  <div className="flex flex-wrap gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setAddClassModalOpen(true)}
                      className="px-3.5 py-2 rounded-xl bg-[#00a6c0] hover:bg-sky-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Nova Turma</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setBatchStudentInitialClassId('');
                        setBatchStudentModalOpen(true);
                      }}
                      className="px-3.5 py-2 rounded-xl bg-[#ed145b] hover:bg-pink-600 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                    >
                      <Users className="w-3.5 h-3.5" />
                      <span>Matricular por Turma</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setAddStudentModalOpen(true)}
                      className="px-3.5 py-2 rounded-xl bg-[#fd9924] hover:bg-amber-600 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                    >
                      <Baby className="w-3.5 h-3.5" />
                      <span>Matricular Criança</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setNewLessonModalOpen(true)}
                      className="px-3.5 py-2 rounded-xl bg-white border border-[#eee0d6] hover:bg-[#faebe1] text-[#211a14] text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                    >
                      <BookOpen className="w-3.5 h-3.5 text-[#00a6c0]" />
                      <span>Novo Plano Curricular</span>
                    </button>
                  </div>
                </div>

                {/* KPI CARDS */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                  <div className="bg-white rounded-2xl p-4 border border-[#eee0d6] shadow-xs">
                    <span className="text-[11px] font-bold text-[#8c6b6d] uppercase">Turmas & Lotação</span>
                    <p className="text-2xl font-extrabold font-['Quicksand'] text-[#211a14] mt-1 tabular-nums">
                      {classrooms.length}
                    </p>
                    <span className="text-xs text-[#00a6c0] font-bold">
                      {metrics.totalStudents}/{metrics.totalCapacity || 0} vagas ({metrics.occupancyPct}%)
                    </span>
                  </div>

                  <div className="bg-white rounded-2xl p-4 border border-[#eee0d6] shadow-xs">
                    <span className="text-[11px] font-bold text-[#8c6b6d] uppercase">Presenças Hoje</span>
                    <p className="text-2xl font-extrabold font-['Quicksand'] text-emerald-700 mt-1 tabular-nums">
                      {metrics.presentToday}
                    </p>
                    <span className="text-xs text-[#5c3f42]">
                      de {attendanceRecords.length} registos lançados
                    </span>
                  </div>

                  <div className="bg-white rounded-2xl p-4 border border-[#eee0d6] shadow-xs">
                    <span className="text-[11px] font-bold text-[#8c6b6d] uppercase">Planos & Observações</span>
                    <p className="text-2xl font-extrabold font-['Quicksand'] text-[#211a14] mt-1 tabular-nums">
                      {lessonPlans.length}
                    </p>
                    <span className="text-xs text-[#5c3f42]">
                      {observations.length} observações das Tias
                    </span>
                  </div>

                  <div className="bg-white rounded-2xl p-4 border border-[#eee0d6] shadow-xs">
                    <span className="text-[11px] font-bold text-[#8c6b6d] uppercase">Casos SPO & Registos</span>
                    <p className="text-2xl font-extrabold font-['Quicksand'] text-amber-700 mt-1 tabular-nums">
                      {metrics.spoCount}
                    </p>
                    <span className="text-xs text-[#5c3f42]">
                      {incidents.length} registos socioemocionais
                    </span>
                  </div>
                </div>

                {/* Grid: Turmas + Últimas Observações */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  <div className="bg-white rounded-2xl p-5 border border-[#eee0d6] shadow-xs space-y-4">
                    <div className="flex items-center justify-between">
                      <h3 className="text-sm font-bold font-['Quicksand'] text-[#211a14]">
                        Ocupação Pedagógica por Sala
                      </h3>
                      <button
                        type="button"
                        onClick={() => setActiveSection('classes')}
                        className="text-xs font-bold text-[#00a6c0] hover:underline cursor-pointer"
                      >
                        Ver todas
                      </button>
                    </div>

                    {classrooms.length === 0 ? (
                      <p className="text-xs text-[#5c3f42]">Ainda não existem turmas registadas.</p>
                    ) : (
                      <div className="space-y-3">
                        {classrooms.map((c) => {
                          const pct = c.capacity > 0 ? Math.min(100, Math.round((c.enrolled / c.capacity) * 100)) : 0;
                          return (
                            <div key={c.id} className="space-y-1.5">
                              <div className="flex items-center justify-between text-xs">
                                <div>
                                  <span className="font-bold text-[#211a14]">{c.name}</span>
                                  <span className="text-[#8c6b6d] ml-2">· {formatEducatorName(c.lead_teacher)}</span>
                                </div>
                                <span className="font-bold tabular-nums text-[#5c3f42]">
                                  {c.enrolled}/{c.capacity}
                                </span>
                              </div>
                              <div className="h-2 rounded-full bg-[#faebe1] overflow-hidden">
                                <div className="h-full bg-[#00a6c0] rounded-full" style={{ width: `${pct}%` }} />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <div className="bg-white rounded-2xl p-5 border border-[#eee0d6] shadow-xs space-y-4">
                    <div className="flex items-center justify-between">
                      <h3 className="text-sm font-bold font-['Quicksand'] text-[#211a14]">
                        Observações Recentes das Educadoras
                      </h3>
                      <button
                        type="button"
                        onClick={() => setActiveSection('supervision')}
                        className="text-xs font-bold text-[#00a6c0] hover:underline cursor-pointer"
                      >
                        Supervisionar
                      </button>
                    </div>

                    {observations.length === 0 ? (
                      <p className="text-xs text-[#5c3f42]">Nenhuma observação registada até ao momento.</p>
                    ) : (
                      <div className="space-y-2.5">
                        {observations.slice(0, 4).map((obs) => (
                          <div key={obs.id} className="p-3 rounded-xl bg-[#fff8f5] border border-[#eee0d6] text-xs space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-bold text-[#211a14]">{obs.student_name}</span>
                              <span className="px-2 py-0.5 rounded bg-sky-100 text-sky-800 text-[10px] font-bold">
                                {obs.classroom_name}
                              </span>
                            </div>
                            <p className="text-[#5c3f42] line-clamp-2">{obs.text}</p>
                            <span className="text-[10px] text-[#8c6b6d] block">
                              {formatEducatorName(obs.recorded_by)} · {obs.category}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* CLASSES & STUDENTS */}
            {activeSection === 'classes' && (
              <div className="space-y-6">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-base font-bold font-['Quicksand'] text-[#211a14]">
                      Turmas, Educadoras Titulares & Matrículas
                    </h3>
                    <p className="text-xs text-[#5c3f42]">
                      {filteredClasses.length} salas · {filteredStudents.length} crianças matriculadas
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => setAddClassModalOpen(true)}
                      className="px-3.5 py-2 rounded-xl bg-[#00a6c0] hover:bg-sky-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                    >
                      <Plus className="w-4 h-4" />
                      <span>Nova Turma</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setBatchStudentInitialClassId('');
                        setBatchStudentModalOpen(true);
                      }}
                      className="px-3.5 py-2 rounded-xl bg-[#ed145b] hover:bg-pink-600 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                    >
                      <Users className="w-4 h-4" />
                      <span>Matricular em Massa por Turma</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setAddStudentModalOpen(true)}
                      className="px-3.5 py-2 rounded-xl bg-[#fd9924] hover:bg-amber-600 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                    >
                      <Baby className="w-4 h-4" />
                      <span>Matricular Criança</span>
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
                            ? 'bg-[#00a6c0] text-white'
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
                          ? 'bg-sky-100 text-sky-900'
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
                          ? 'bg-sky-100 text-sky-900'
                          : 'bg-[#fff8f5] text-[#5c3f42] hover:bg-[#faebe1]'
                      }`}
                    >
                      Alfabética (A–Z)
                    </button>
                  </div>
                </div>

                {filteredClasses.length === 0 ? (
                  <div className="bg-white rounded-2xl p-8 border border-[#eee0d6] text-center text-xs text-[#5c3f42]">
                    Nenhuma turma encontrada para os filtros selecionados.
                  </div>
                ) : classSortMode === 'type_alpha' ? (
                  <div className="space-y-5">
                    {groupedFilteredClasses.map((group) => (
                      <div key={group.label} className="space-y-3">
                        <div className="flex items-center justify-between border-b border-[#eee0d6] pb-1.5">
                          <h4 className="text-xs font-extrabold uppercase tracking-wider text-[#00a6c0]">
                            {group.label}
                          </h4>
                          <span className="text-[11px] font-bold text-[#8c6b6d]">
                            {group.items.length} turma{group.items.length === 1 ? '' : 's'} · ordem A–Z
                          </span>
                        </div>
                        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                          {group.items.map((cls) => (
                            <div key={cls.id} className="bg-white rounded-2xl p-5 border border-[#eee0d6] shadow-xs space-y-3 flex flex-col justify-between">
                              <div className="space-y-3">
                                <div className="flex items-start justify-between gap-2">
                                  <div>
                                    <span className="text-[10px] font-bold uppercase tracking-wider text-[#00a6c0]">
                                      {cls.cycle}
                                    </span>
                                    <h4 className="font-bold text-base font-['Quicksand'] text-[#211a14]">
                                      {cls.name}
                                    </h4>
                                  </div>
                                  <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-sky-50 text-[#00a6c0] border border-sky-200 tabular-nums">
                                    {cls.enrolled}/{cls.capacity}
                                  </span>
                                </div>
                                <div className="text-xs text-[#5c3f42] space-y-1">
                                  <p>
                                    <strong>Educadora Titular:</strong> {formatEducatorName(cls.lead_teacher)}
                                  </p>
                                  <p>
                                    <strong>Sala:</strong> {cls.room} · <strong>Rácio:</strong> {cls.ratio}
                                  </p>
                                </div>
                              </div>
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setBatchStudentInitialClassId(cls.id);
                                    setBatchStudentModalOpen(true);
                                  }}
                                  className="flex-1 py-2 px-3 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                                >
                                  <Users className="w-3.5 h-3.5 text-[#fd9924]" />
                                  <span>Matricular Alunos</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openDeleteClassModal(cls)}
                                  title={`Eliminar turma ${cls.name}`}
                                  aria-label={`Eliminar turma ${cls.name}`}
                                  className="py-2 px-3 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-bold text-xs flex items-center justify-center gap-1 cursor-pointer transition-colors"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                  <span>Eliminar</span>
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    {filteredClasses.map((cls) => (
                      <div key={cls.id} className="bg-white rounded-2xl p-5 border border-[#eee0d6] shadow-xs space-y-3 flex flex-col justify-between">
                        <div className="space-y-3">
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <span className="text-[10px] font-bold uppercase tracking-wider text-[#00a6c0]">
                                {cls.cycle}
                              </span>
                              <h4 className="font-bold text-base font-['Quicksand'] text-[#211a14]">
                                {cls.name}
                              </h4>
                            </div>
                            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-sky-50 text-[#00a6c0] border border-sky-200 tabular-nums">
                              {cls.enrolled}/{cls.capacity}
                            </span>
                          </div>
                          <div className="text-xs text-[#5c3f42] space-y-1">
                            <p>
                              <strong>Educadora Titular:</strong> {formatEducatorName(cls.lead_teacher)}
                            </p>
                            <p>
                              <strong>Sala:</strong> {cls.room} · <strong>Rácio:</strong> {cls.ratio}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setBatchStudentInitialClassId(cls.id);
                              setBatchStudentModalOpen(true);
                            }}
                            className="flex-1 py-2 px-3 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                          >
                            <Users className="w-3.5 h-3.5 text-[#fd9924]" />
                            <span>Matricular Alunos</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => openDeleteClassModal(cls)}
                            title={`Eliminar turma ${cls.name}`}
                            aria-label={`Eliminar turma ${cls.name}`}
                            className="py-2 px-3 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-bold text-xs flex items-center justify-center gap-1 cursor-pointer transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Eliminar</span>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="bg-white rounded-2xl border border-[#eee0d6] shadow-xs overflow-hidden">
                  <div className="p-4 border-b border-[#eee0d6] flex items-center justify-between">
                    <h4 className="text-sm font-bold font-['Quicksand'] text-[#211a14]">
                      Lista Pedagógica de Crianças ({filteredStudents.length})
                    </h4>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-[#fff8f5] border-b border-[#eee0d6] text-[#5c3f42] font-bold uppercase text-[10px]">
                        <tr>
                          <th className="p-3.5">Nº / Criança</th>
                          <th className="p-3.5">Turma & Idade</th>
                          <th className="p-3.5">Educadora Titular</th>
                          <th className="p-3.5">Encarregado & Contacto</th>
                          <th className="p-3.5">Cuidados & Alergias</th>
                          <th className="p-3.5 text-right">Ações</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#eee0d6]">
                        {filteredStudents.map((st) => (
                          <tr key={st.id} className="hover:bg-[#fff8f5]">
                            <td className="p-3.5 font-bold text-[#211a14]">
                              Nº {st.student_number} · {st.name}
                            </td>
                            <td className="p-3.5 text-[#5c3f42]">
                              <span className="font-semibold text-[#211a14] block">{st.classroom_name}</span>
                              <span className="text-[11px]">{st.age}</span>
                            </td>
                            <td className="p-3.5 text-[#5c3f42]">{formatEducatorName(st.teacher_name)}</td>
                            <td className="p-3.5">
                              <span className="font-semibold text-[#5c3f42] block">{st.responsible_name}</span>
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
                                <span className="px-2 py-0.5 rounded bg-rose-50 text-rose-800 border border-rose-200 font-bold text-[10px]">
                                  {st.allergies.join(', ')}
                                </span>
                              ) : (
                                <span className="text-emerald-700 font-semibold text-[11px]">Sem alergias registadas</span>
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
                        {filteredStudents.length === 0 && (
                          <tr>
                            <td colSpan={6} className="p-6 text-center text-[#5c3f42]">
                              Nenhuma criança encontrada para o filtro atual.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}

            {/* SUPERVISION & ROUTINES */}
            {activeSection === 'supervision' && (
              <div className="space-y-6">
                <div className="bg-white rounded-2xl p-5 border border-[#eee0d6] shadow-xs space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-bold font-['Quicksand'] text-[#211a14] flex items-center gap-2">
                      <Users className="w-4 h-4 text-[#00a6c0]" />
                      <span>Equipa Pedagógica & Educadoras (Tias) ({educators.length})</span>
                    </h3>
                  </div>
                  {educators.length === 0 ? (
                    <p className="text-xs text-[#5c3f42]">Nenhuma educadora registada ainda.</p>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                      {educators.map((ed) => (
                        <div key={ed.id} className="p-3.5 rounded-xl bg-[#fff8f5] border border-[#eee0d6] text-xs space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-[#211a14]">
                              {ed.role === 'educador' ? formatEducatorName(ed.name) : ed.name}
                            </span>
                            <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                              ed.status === 'Ativo' ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'
                            }`}>
                              {ed.status}
                            </span>
                          </div>
                          <p className="text-[#5c3f42]">{ed.title}</p>
                          <p className="text-[11px] text-[#8c6b6d]">{ed.email}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="bg-white rounded-2xl p-5 border border-[#eee0d6] shadow-xs space-y-3">
                  <h3 className="text-sm font-bold font-['Quicksand'] text-[#211a14]">
                    Chamada de Hoje ({filteredAttendance.length} registos)
                  </h3>
                  {filteredAttendance.length === 0 ? (
                    <p className="text-xs text-[#5c3f42]">Nenhuma presença lançada hoje para este filtro.</p>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
                      {filteredAttendance.map((att) => (
                        <div key={att.id} className="p-3 rounded-xl bg-[#fff8f5] border border-[#eee0d6] flex items-center justify-between gap-2">
                          <div>
                            <p className="font-bold text-[#211a14]">{att.student_name}</p>
                            <p className="text-[11px] text-[#5c3f42]">{att.classroom_name} · {formatAuthorLabel(att.recorded_by)}</p>
                          </div>
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                              att.status === 'Presente'
                                ? 'bg-emerald-100 text-emerald-800'
                                : att.status === 'Atrasado'
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-rose-100 text-rose-800'
                            }`}
                          >
                            {att.status}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="space-y-3">
                  <h3 className="text-sm font-bold font-['Quicksand'] text-[#211a14]">
                    Observações Qualitativas das Educadoras ({filteredObservations.length})
                  </h3>
                  {filteredObservations.length === 0 ? (
                    <div className="bg-white p-6 rounded-2xl border border-[#eee0d6] text-xs text-[#5c3f42]">
                      Nenhuma observação registada para o filtro atual.
                    </div>
                  ) : (
                    filteredObservations.map((obs) => (
                      <div key={obs.id} className="bg-white rounded-2xl p-5 border border-[#eee0d6] shadow-xs space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-bold text-sm text-[#211a14]">{obs.student_name}</span>
                            <span className="px-2 py-0.5 rounded bg-sky-50 text-[#00a6c0] text-[10px] font-bold border border-sky-200">
                              {obs.classroom_name}
                            </span>
                            <span className="px-2 py-0.5 rounded bg-[#faebe1] text-[#5c3f42] text-[10px] font-bold">
                              {obs.category}
                            </span>
                          </div>
                          <span className="text-[11px] text-[#8c6b6d]">
                            {new Date(obs.created_at).toLocaleString('pt-PT')}
                          </span>
                        </div>
                        <p className="text-xs text-[#211a14] bg-[#fff8f5] p-3 rounded-xl border border-[#eee0d6]">
                          "{obs.text}"
                        </p>
                        <div className="flex items-center justify-between text-[11px] text-[#5c3f42]">
                          <span className="flex items-center gap-1 font-semibold">
                            <Heart className="w-3.5 h-3.5 text-[#ed145b]" />
                            {formatAuthorLabel(obs.recorded_by)}
                          </span>
                          <span className="font-bold text-emerald-700">
                            {obs.notified_parents ? 'Partilhado com a Família' : 'Registo Interno'}
                          </span>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            {/* LESSON PLANS */}
            {activeSection === 'lessons' && (
              <div className="space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-base font-bold font-['Quicksand'] text-[#211a14]">
                      Planos Curriculares & Atividades Lúdicas
                    </h3>
                    <p className="text-xs text-[#5c3f42]">
                      {filteredLessons.length} plano(s) registado(s) pela Direcção Pedagógica e Educadoras
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setNewLessonModalOpen(true)}
                    className="px-3.5 py-2 rounded-xl bg-[#00a6c0] hover:bg-sky-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                    <span>Novo Plano Curricular</span>
                  </button>
                </div>

                {filteredLessons.length === 0 ? (
                  <div className="bg-white p-8 rounded-2xl border border-[#eee0d6] text-center text-xs text-[#5c3f42]">
                    Nenhum plano curricular registado ainda.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    {filteredLessons.map((lesson) => (
                      <div key={lesson.id} className="bg-white p-5 rounded-2xl border border-[#eee0d6] shadow-xs flex flex-col justify-between space-y-3">
                        <div className="space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-bold px-2 py-0.5 rounded-md bg-sky-100 text-[#00a6c0]">
                              {lesson.classroom_name}
                            </span>
                            <span className="text-[11px] text-[#8c6b6d] font-semibold">{lesson.time_slot}</span>
                          </div>
                          <h4 className="font-bold text-sm text-[#211a14]">{lesson.title}</h4>
                          <p className="text-[11px] font-bold text-[#5c3f42]">{lesson.subject}</p>
                          <p className="text-xs text-[#5c3f42] flex items-center gap-1">
                            <Calendar className="w-3.5 h-3.5 text-[#8c6b6d]" />
                            <span>{lesson.lesson_date}</span> · <span>{lesson.room}</span>
                          </p>
                          <div className="p-3 bg-[#fff8f5] rounded-xl border border-[#eee0d6] text-xs text-[#5c3f42]">
                            {lesson.summary}
                          </div>
                        </div>
                        <div className="pt-2 border-t border-[#eee0d6] text-[11px] text-[#8c6b6d] flex items-center justify-between">
                          <span>{formatAuthorLabel(lesson.created_by)}</span>
                          <span className="font-bold text-emerald-700">{lesson.status}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* INCIDENTS & SPO */}
            {activeSection === 'incidents' && (
              <div className="space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-base font-bold font-['Quicksand'] text-[#211a14]">
                      Ocorrências Pedagógicas & Acompanhamento SPO
                    </h3>
                    <p className="text-xs text-[#5c3f42]">
                      Registo confidencial de méritos, desenvolvimento socioemocional e encaminhamento psicológico
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={students.length === 0}
                    onClick={() => setNewIncidentModalOpen(true)}
                    className="px-3.5 py-2 rounded-xl bg-[#00a6c0] hover:bg-sky-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Plus className="w-4 h-4" />
                    <span>Novo Registo SPO / Mérito</span>
                  </button>
                </div>

                {filteredIncidents.length === 0 ? (
                  <div className="bg-white p-8 rounded-2xl border border-[#eee0d6] text-center text-xs text-[#5c3f42]">
                    Nenhum registo pedagógico ou encaminhamento SPO encontrado.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {filteredIncidents.map((inc) => (
                      <div key={inc.id} className="bg-white p-5 rounded-2xl border border-[#eee0d6] shadow-xs space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span
                              className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                                inc.type === 'Mérito Positivo'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-amber-100 text-amber-800'
                              }`}
                            >
                              {inc.type}
                            </span>
                            <h4 className="font-bold text-sm text-[#211a14]">
                              {inc.student_name} — {inc.title}
                            </h4>
                            {inc.spo_referral && (
                              <span className="px-2 py-0.5 rounded bg-purple-100 text-purple-800 text-[10px] font-bold">
                                Encaminhado SPO
                              </span>
                            )}
                          </div>
                          <span className="text-xs text-[#8c6b6d]">{inc.incident_date}</span>
                        </div>
                        <p className="text-xs text-[#5c3f42]">{inc.description}</p>
                        {inc.teacher_note && (
                          <p className="text-[11px] bg-[#fff8f5] p-2.5 rounded-xl border border-[#eee0d6] text-[#5c3f42]">
                            <strong>Orientação:</strong> {inc.teacher_note}
                          </p>
                        )}
                        <div className="flex items-center justify-between text-[11px] text-[#8c6b6d] pt-1">
                          <span>Registado por {formatAuthorLabel(inc.created_by)}</span>
                          <span>{inc.notified_family ? 'Família notificada' : 'Acompanhamento interno'}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* PEDAGOGICAL ANNOUNCEMENTS */}
            {activeSection === 'announcements' && (
              <div className="space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-base font-bold font-['Quicksand'] text-[#211a14]">
                      Circulares & Orientações Pedagógicas
                    </h3>
                    <p className="text-xs text-[#5c3f42]">
                      Envio de planos semanais, reuniões de pais e avisos curriculares para as famílias ou Tias
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setCommsModalOpen(true)}
                    className="px-3.5 py-2 rounded-xl bg-[#00a6c0] hover:bg-sky-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Send className="w-4 h-4" />
                    <span>Nova Circular Pedagógica</span>
                  </button>
                </div>

                {announcements.length === 0 ? (
                  <div className="bg-white p-8 rounded-2xl border border-[#eee0d6] text-center text-xs text-[#5c3f42]">
                    Nenhuma circular publicada ainda.
                  </div>
                ) : (
                  announcements.map((ann) => (
                    <div key={ann.id} className="bg-white p-5 rounded-2xl border border-[#eee0d6] shadow-xs space-y-2.5">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <h4 className="font-bold text-sm font-['Quicksand'] text-[#211a14]">{ann.title}</h4>
                        <span className="text-xs text-[#8c6b6d]">
                          {new Date(ann.created_at).toLocaleDateString('pt-PT')}
                        </span>
                      </div>
                      <p className="text-xs text-[#5c3f42] whitespace-pre-line">{ann.content}</p>
                      {ann.attachment_name && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#fff8f5] border border-[#eee0d6] px-3 py-2 text-xs">
                          <div className="flex items-center gap-2 min-w-0">
                            <Paperclip className="w-3.5 h-3.5 text-[#00a6c0] shrink-0" />
                            <span className="font-bold text-[#211a14] truncate">{ann.attachment_name}</span>
                          </div>
                          <button
                            type="button"
                            disabled={downloadingAnnId === ann.id}
                            onClick={() => handleDownloadAttachment(ann)}
                            className="px-2.5 py-1 rounded-lg bg-white border border-[#eee0d6] text-[#00a6c0] font-bold text-[11px] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Download className="w-3 h-3" />
                            <span>{downloadingAnnId === ann.id ? 'A descarregar...' : 'Descarregar'}</span>
                          </button>
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-2 text-[10px]">
                        <span className="font-bold text-[#5c3f42] bg-[#faebe1] px-2 py-0.5 rounded-md">
                          Autor: {ann.author}
                        </span>
                        <span className="font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md">
                          Público: {ann.target}
                        </span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </main>
      </div>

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
                  placeholder="Ex: Maternal II - Girassol"
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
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
                  placeholder="Ex: Clara Marques"
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                />
              </div>
              <div>
                <label className="font-bold text-[#5c3f42] block mb-1">Sala / Pavilhão</label>
                <input
                  type="text"
                  value={classRoom}
                  onChange={(e) => setClassRoom(e.target.value)}
                  placeholder="Ex: Ala Criativa - Sala 03"
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setAddClassModalOpen(false)} className="px-4 py-2 bg-[#faebe1] text-[#5c3f42] rounded-xl font-bold">
                  Cancelar
                </button>
                <button type="submit" disabled={submitting} className="px-4 py-2 bg-[#00a6c0] text-white rounded-xl font-bold cursor-pointer">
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
              <h3 className="font-bold text-sm text-[#211a14] font-['Quicksand']">Matricular Criança na Turma</h3>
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
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Turma (Opcional)</label>
                  <select
                    value={studentClassroom}
                    onChange={(e) => setStudentClassroom(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-white"
                  >
                    <option value="">A definir</option>
                    {groupedAllClassrooms.map((group) => (
                      <optgroup key={group.label} label={group.label}>
                        {group.items.map((c) => (
                          <option key={c.id} value={c.name}>{c.name}</option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Idade (Opcional)</label>
                  <input
                    type="text"
                    value={studentAge}
                    onChange={(e) => setStudentAge(e.target.value)}
                    placeholder="Ex: 3 anos (ou vazio)"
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
                <label className="font-bold text-[#5c3f42] block mb-1">Alergias (Opcional)</label>
                <input
                  type="text"
                  value={studentAllergies}
                  onChange={(e) => setStudentAllergies(e.target.value)}
                  placeholder="Separadas por vírgula"
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setAddStudentModalOpen(false)} className="px-4 py-2 bg-[#faebe1] text-[#5c3f42] rounded-xl font-bold">
                  Cancelar
                </button>
                <button type="submit" disabled={submitting} className="px-4 py-2 bg-[#fd9924] text-white rounded-xl font-bold cursor-pointer">
                  {submitting ? 'A matricular...' : 'Confirmar Matrícula'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: EDITAR CRIANÇA & RELAÇÃO */}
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

      {/* MODAL: NOVO PLANO CURRICULAR */}
      {newLessonModalOpen && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-60 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-[#eee0d6]">
            <div className="flex items-center justify-between pb-3 border-b border-[#eee0d6]">
              <h3 className="font-bold text-sm text-[#211a14] font-['Quicksand']">Novo Plano Curricular</h3>
              <button type="button" onClick={() => setNewLessonModalOpen(false)} className="p-1 text-[#8c6b6d]">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateLessonPlan} className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Turma *</label>
                  <select
                    value={lessonClassroom}
                    onChange={(e) => setLessonClassroom(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-white"
                  >
                    {groupedAllClassrooms.map((group) => (
                      <optgroup key={group.label} label={group.label}>
                        {group.items.map((c) => (
                          <option key={c.id} value={c.name}>{c.name}</option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Área Curricular *</label>
                  <input
                    type="text"
                    required
                    value={lessonSubject}
                    onChange={(e) => setLessonSubject(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                  />
                </div>
              </div>
              <div>
                <label className="font-bold text-[#5c3f42] block mb-1">Título da Atividade *</label>
                <input
                  type="text"
                  required
                  value={lessonTitle}
                  onChange={(e) => setLessonTitle(e.target.value)}
                  placeholder="Ex: Oficina de Cores & Motricidade Fina"
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Data</label>
                  <input
                    type="date"
                    value={lessonDate}
                    onChange={(e) => setLessonDate(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                  />
                </div>
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Horário</label>
                  <input
                    type="text"
                    value={lessonTimeSlot}
                    onChange={(e) => setLessonTimeSlot(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                  />
                </div>
              </div>
              <div>
                <label className="font-bold text-[#5c3f42] block mb-1">Sala / Espaço</label>
                <input
                  type="text"
                  value={lessonRoom}
                  onChange={(e) => setLessonRoom(e.target.value)}
                  placeholder="Ex: Pátio Sensorial"
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                />
              </div>
              <div>
                <label className="font-bold text-[#5c3f42] block mb-1">Objetivos & Resumo *</label>
                <textarea
                  rows={3}
                  required
                  value={lessonSummary}
                  onChange={(e) => setLessonSummary(e.target.value)}
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setNewLessonModalOpen(false)} className="px-4 py-2 bg-[#faebe1] text-[#5c3f42] rounded-xl font-bold">
                  Cancelar
                </button>
                <button type="submit" disabled={submitting} className="px-4 py-2 bg-[#00a6c0] text-white rounded-xl font-bold cursor-pointer">
                  {submitting ? 'A guardar...' : 'Publicar Plano'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: OCORRÊNCIA / SPO */}
      {newIncidentModalOpen && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-60 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-[#eee0d6]">
            <div className="flex items-center justify-between pb-3 border-b border-[#eee0d6]">
              <h3 className="font-bold text-sm text-[#211a14] font-['Quicksand']">Novo Registo Pedagógico / SPO</h3>
              <button type="button" onClick={() => setNewIncidentModalOpen(false)} className="p-1 text-[#8c6b6d]">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateIncident} className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Criança *</label>
                  <select
                    value={incStudentName}
                    onChange={(e) => setIncStudentName(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-white"
                  >
                    {students.map((s) => (
                      <option key={s.id} value={s.name}>{s.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Tipo *</label>
                  <select
                    value={incType}
                    onChange={(e) => setIncType(e.target.value as 'Mérito Positivo' | 'Apoio Socioemocional')}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-white"
                  >
                    <option value="Apoio Socioemocional">Apoio Socioemocional</option>
                    <option value="Mérito Positivo">Mérito Positivo</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="font-bold text-[#5c3f42] block mb-1">Título *</label>
                <input
                  type="text"
                  required
                  value={incTitle}
                  onChange={(e) => setIncTitle(e.target.value)}
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                />
              </div>
              <div>
                <label className="font-bold text-[#5c3f42] block mb-1">Descrição *</label>
                <textarea
                  rows={3}
                  required
                  value={incDescription}
                  onChange={(e) => setIncDescription(e.target.value)}
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                />
              </div>
              <div>
                <label className="font-bold text-[#5c3f42] block mb-1">Orientação Pedagógica (Opcional)</label>
                <input
                  type="text"
                  value={incNote}
                  onChange={(e) => setIncNote(e.target.value)}
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                />
              </div>
              <div className="space-y-1.5">
                <label className="flex items-center gap-2 font-bold text-[#5c3f42] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={incSpoReferral}
                    onChange={(e) => setIncSpoReferral(e.target.checked)}
                    className="accent-[#00a6c0]"
                  />
                  <span>Encaminhar para acompanhamento do SPO</span>
                </label>
                <label className="flex items-center gap-2 font-bold text-[#5c3f42] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={incNotifyFamily}
                    onChange={(e) => setIncNotifyFamily(e.target.checked)}
                    className="accent-[#00a6c0]"
                  />
                  <span>Notificar Encarregado de Educação</span>
                </label>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setNewIncidentModalOpen(false)} className="px-4 py-2 bg-[#faebe1] text-[#5c3f42] rounded-xl font-bold">
                  Cancelar
                </button>
                <button type="submit" disabled={submitting} className="px-4 py-2 bg-[#00a6c0] text-white rounded-xl font-bold cursor-pointer">
                  {submitting ? 'A guardar...' : 'Guardar Registo'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: CIRCULAR PEDAGÓGICA */}
      {commsModalOpen && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-60 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-[#eee0d6] max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-[#eee0d6]">
              <h3 className="font-bold text-sm text-[#211a14] font-['Quicksand']">Nova Circular Pedagógica</h3>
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
                  placeholder="Ex: Reunião Trimestral de Avaliação Pedagógica"
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Destinatários</label>
                  <select
                    value={annTarget}
                    onChange={(e) => setAnnTarget(e.target.value as 'todos' | 'pais' | 'educadoras')}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-white"
                  >
                    <option value="educadoras">Apenas Educadoras (Tias)</option>
                    <option value="pais">Apenas Encarregados</option>
                    <option value="todos">Toda a Comunidade Escolar</option>
                  </select>
                </div>
                <div>
                  <label className="font-bold text-[#5c3f42] block mb-1">Prioridade</label>
                  <select
                    value={annPriority}
                    onChange={(e) => setAnnPriority(e.target.value as 'normal' | 'importante' | 'urgente')}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-white"
                  >
                    <option value="normal">Normal</option>
                    <option value="importante">Importante</option>
                    <option value="urgente">Urgente</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="font-bold text-[#5c3f42] block mb-1">Mensagem *</label>
                <textarea
                  rows={4}
                  required={!annAttachment}
                  value={annContent}
                  onChange={(e) => setAnnContent(e.target.value)}
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6]"
                />
              </div>
              <div>
                <label className="font-bold text-[#5c3f42] block mb-1">Canais de Envio</label>
                <div className="flex flex-wrap gap-1.5">
                  {['App Push', 'E-mail', 'Portal'].map((ch) => (
                    <button
                      key={ch}
                      type="button"
                      onClick={() => toggleChannel(ch)}
                      className={`px-2.5 py-1 rounded-lg font-bold text-[11px] border cursor-pointer ${
                        annChannels.includes(ch)
                          ? 'bg-[#00a6c0] text-white border-[#00a6c0]'
                          : 'bg-[#fff8f5] text-[#5c3f42] border-[#eee0d6]'
                      }`}
                    >
                      {ch}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="font-bold text-[#5c3f42] block mb-1">Documento Anexo (Opcional)</label>
                <label className="flex items-center justify-center gap-2 p-2.5 rounded-xl border border-dashed border-[#d9c3b6] bg-[#fff8f5] cursor-pointer text-[#5c3f42] font-semibold">
                  <Upload className="w-4 h-4 text-[#00a6c0]" />
                  <span>{annAttachment ? annAttachment.name : 'Anexar PDF, Word ou Imagem (máx. 3 MB)'}</span>
                  <input type="file" accept=".pdf,.doc,.docx,.txt,image/*" onChange={handleAnnouncementFileChange} className="hidden" />
                </label>
                {annAttachmentError && <p className="text-rose-600 text-[11px] mt-1">{annAttachmentError}</p>}
              </div>
              <label className="flex items-center gap-2 font-bold text-[#5c3f42] cursor-pointer">
                <input
                  type="checkbox"
                  checked={annAuthReq}
                  onChange={(e) => setAnnAuthReq(e.target.checked)}
                  className="accent-[#00a6c0]"
                />
                <span>Requer assinatura digital dos pais</span>
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setCommsModalOpen(false)} className="px-4 py-2 bg-[#faebe1] text-[#5c3f42] rounded-xl font-bold">
                  Cancelar
                </button>
                <button type="submit" disabled={submitting} className="px-4 py-2 bg-[#00a6c0] text-white rounded-xl font-bold flex items-center gap-1.5 cursor-pointer">
                  <FileText className="w-3.5 h-3.5" />
                  <span>{submitting ? 'A publicar...' : 'Publicar'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {deleteClassTarget && (() => {
        const affectedStudents = students.filter(
          (s) => s.classroom_id === deleteClassTarget.id || s.classroom_name === deleteClassTarget.name
        );
        const otherGroupedClasses = groupClassroomsByType<DbClassroom>(
          classrooms.filter((c) => c.id !== deleteClassTarget.id)
        );
        const hasOtherClasses = otherGroupedClasses.some((g) => g.items.length > 0);
        return (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="ped-delete-class-modal-title"
            className="fixed inset-0 z-60 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
          >
            <div className="bg-white rounded-3xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-rose-200">
              <div className="flex items-start justify-between gap-3 pb-3 border-b border-[#eee0d6]">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-rose-100 text-rose-600 flex items-center justify-center shrink-0">
                    <Trash2 className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 id="ped-delete-class-modal-title" className="font-bold text-sm text-[#211a14] font-['Quicksand']">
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
                        name="pedDeleteClassStudentMode"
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
                            name="pedDeleteClassStudentMode"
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
        classrooms={classrooms}
        initialClassroomId={batchStudentInitialClassId}
        onEnrolled={(result) => {
          setStudents((prev) => [...prev, ...result.students]);
          if (result.classroomName && result.classroomName !== 'A definir') {
            setClassrooms((prev) =>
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
            }.`
          );
        }}
      />
    </div>
  );
}
