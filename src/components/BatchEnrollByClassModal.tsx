import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ClipboardList,
  Plus,
  Trash2,
  Users,
  X
} from 'lucide-react';
import { DbClassroom, DbStudent, GUARDIAN_RELATIONSHIP_OPTIONS, portalApi } from '../lib/api';
import { formatEducatorName } from '../utils/formatters';
import { groupClassroomsByType, sortClassroomsByTypeAndName } from '../utils/classroomSort';

interface BatchStudentDraftRow {
  key: string;
  name: string;
  age: string;
  responsibleName: string;
  guardianRelationship: string;
  guardianPhone: string;
  guardianEmail: string;
  allergies: string;
}

interface BatchEnrollByClassModalProps {
  open: boolean;
  onClose: () => void;
  authToken: string;
  classrooms: DbClassroom[];
  initialClassroomId?: string;
  onEnrolled: (result: {
    createdCount: number;
    skippedCount: number;
    classroomName: string;
    students: DbStudent[];
  }) => void;
}

function createEmptyRow(idx: number): BatchStudentDraftRow {
  return {
    key: `row-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 7)}`,
    name: '',
    age: '',
    responsibleName: '',
    guardianRelationship: '',
    guardianPhone: '',
    guardianEmail: '',
    allergies: ''
  };
}

function looksLikePhone(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('@') || /[a-zA-Z]/.test(trimmed)) return false;
  const digits = trimmed.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 16;
}

function matchKnownRelationshipOption(raw: string): string {
  const norm = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
  if (!norm) return '';
  if (norm === 'mae' || norm === 'mother') return 'Mãe';
  if (norm === 'pai' || norm === 'father') return 'Pai';
  if (norm === 'avo') return raw.toLowerCase().includes('ô') ? 'Avô' : 'Avó';
  if (norm === 'tia') return 'Tia';
  if (norm === 'tio') return 'Tio';
  if (norm === 'irma') return 'Irmã';
  if (norm === 'irmao') return 'Irmão';
  if (norm === 'tutor' || norm === 'tutor legal') return 'Tutor Legal';
  if (norm === 'madrinha' || norm === 'padrinho' || norm === 'madrinha / padrinho') {
    return 'Madrinha / Padrinho';
  }
  if (norm === 'outro' || norm === 'outra') return 'Outro';
  return '';
}

export default function BatchEnrollByClassModal({
  open,
  onClose,
  authToken,
  classrooms,
  initialClassroomId,
  onEnrolled
}: BatchEnrollByClassModalProps) {
  const [selectedClassroomId, setSelectedClassroomId] = useState<string>('');
  const [rows, setRows] = useState<BatchStudentDraftRow[]>(() => [
    createEmptyRow(0),
    createEmptyRow(1),
    createEmptyRow(2)
  ]);
  const [quickListText, setQuickListText] = useState('');
  const [quickListOpen, setQuickListOpen] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const sortedClassrooms = useMemo(
    () => sortClassroomsByTypeAndName(classrooms, 'type_alpha'),
    [classrooms]
  );

  const groupedClassrooms = useMemo(
    () => groupClassroomsByType(sortedClassrooms),
    [sortedClassrooms]
  );

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    if (initialClassroomId && sortedClassrooms.some((c) => c.id === initialClassroomId)) {
      setSelectedClassroomId(initialClassroomId);
    } else if (sortedClassrooms.length > 0) {
      setSelectedClassroomId((prev) =>
        prev && sortedClassrooms.some((c) => c.id === prev) ? prev : sortedClassrooms[0].id
      );
    } else {
      setSelectedClassroomId('');
    }
  }, [open, initialClassroomId, sortedClassrooms]);

  const selectedClassroom = useMemo(
    () => sortedClassrooms.find((c) => c.id === selectedClassroomId) || null,
    [sortedClassrooms, selectedClassroomId]
  );

  const readyRows = useMemo(
    () => rows.filter((r) => r.name.trim().length > 0),
    [rows]
  );

  if (!open) return null;

  const updateRow = (key: string, field: keyof BatchStudentDraftRow, value: string) => {
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, [field]: value } : r)));
  };

  const handleAddRows = (count: number) => {
    setRows((prev) => [
      ...prev,
      ...Array.from({ length: count }, (_, idx) => createEmptyRow(prev.length + idx))
    ]);
  };

  const handleRemoveRow = (key: string) => {
    setRows((prev) => {
      const next = prev.filter((r) => r.key !== key);
      return next.length > 0 ? next : [createEmptyRow(0)];
    });
  };

  const handleResetRows = () => {
    setRows([createEmptyRow(0), createEmptyRow(1), createEmptyRow(2)]);
    setQuickListText('');
    setErrorMsg(null);
  };

  const handleParseQuickList = () => {
    const lines = quickListText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    if (lines.length === 0) {
      setErrorMsg('Cole ou escreva pelo menos um nome na lista rápida.');
      return;
    }

    const parsedRows: BatchStudentDraftRow[] = lines.slice(0, 200).map((line, idx) => {
      const sep = line.includes(';') ? ';' : line.includes('\t') ? '\t' : line.includes(',') ? ',' : null;
      if (!sep) {
        return {
          ...createEmptyRow(idx),
          name: line
        };
      }
      const parts = line.split(sep).map((p) => p.trim());
      if (parts.length === 2 && looksLikePhone(parts[1])) {
        return {
          ...createEmptyRow(idx),
          name: parts[0] || '',
          guardianPhone: parts[1]
        };
      }

      let guardianRelationship = '';
      let guardianPhone = '';
      let guardianEmail = '';
      const allergyParts: string[] = [];

      for (const part of parts.slice(3)) {
        if (!part) continue;
        if (!guardianEmail && part.includes('@')) {
          guardianEmail = part;
          continue;
        }
        const matchedRel = !guardianRelationship ? matchKnownRelationshipOption(part) : '';
        if (matchedRel) {
          guardianRelationship = matchedRel;
          continue;
        }
        if (!guardianPhone && looksLikePhone(part)) {
          guardianPhone = part;
          continue;
        }
        allergyParts.push(part);
      }

      return {
        ...createEmptyRow(idx),
        name: parts[0] || '',
        age: parts[1] || '',
        responsibleName: parts[2] || '',
        guardianRelationship,
        guardianPhone,
        guardianEmail,
        allergies: allergyParts.filter(Boolean).join(', ')
      };
    });

    setRows((prev) => {
      const nonEmptyExisting = prev.filter(
        (r) =>
          r.name.trim() ||
          r.age.trim() ||
          r.responsibleName.trim() ||
          r.guardianRelationship.trim() ||
          r.guardianPhone.trim() ||
          r.guardianEmail.trim() ||
          r.allergies.trim()
      );
      return [...nonEmptyExisting, ...parsedRows];
    });
    setQuickListText('');
    setErrorMsg(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (readyRows.length === 0) {
      setErrorMsg('Preencha o nome de pelo menos uma criança para matricular.');
      return;
    }

    for (let i = 0; i < readyRows.length; i += 1) {
      const email = readyRows[i].guardianEmail.trim();
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        setErrorMsg(`E-mail do encarregado inválido para "${readyRows[i].name}".`);
        return;
      }
    }

    setSubmitting(true);
    try {
      const result = await portalApi.createBatchStudents(authToken, {
        classroomId: selectedClassroom?.id || undefined,
        classroomName: selectedClassroom?.name || 'A definir',
        students: readyRows.map((r) => ({
          name: r.name.trim(),
          age: r.age.trim() || undefined,
          responsibleName: r.responsibleName.trim() || undefined,
          guardianRelationship: r.guardianRelationship.trim() || undefined,
          guardianPhone: r.guardianPhone.trim() || undefined,
          guardianEmail: r.guardianEmail.trim() || undefined,
          allergies: r.allergies
            .split(',')
            .map((a) => a.trim())
            .filter(Boolean)
        }))
      });

      onEnrolled(result);
      handleResetRows();
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao matricular crianças em massa.');
    } finally {
      setSubmitting(false);
    }
  };

  const availableSpots = selectedClassroom
    ? Math.max(0, (selectedClassroom.capacity || 0) - (selectedClassroom.enrolled || 0))
    : null;
  const exceedsCapacity =
    selectedClassroom !== null &&
    availableSpots !== null &&
    readyRows.length > availableSpots;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="batch-enroll-modal-title"
      className="fixed inset-0 z-60 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
    >
      <div className="bg-white rounded-3xl max-w-4xl w-full max-h-[92vh] flex flex-col shadow-2xl border border-[#eee0d6] overflow-hidden">
        {/* Cabeçalho */}
        <div className="px-6 py-4 border-b border-[#eee0d6] flex items-center justify-between bg-[#fff8f5]">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-amber-100 text-[#fd9924] flex items-center justify-center shrink-0">
              <Users className="w-4 h-4" />
            </div>
            <div>
              <h3
                id="batch-enroll-modal-title"
                className="font-bold text-sm text-[#211a14] font-['Quicksand']"
              >
                Matricular Crianças em Massa por Turma
              </h3>
              <p className="text-[11px] text-[#5c3f42]">
                Escolha a turma de destino e adicione várias crianças de uma vez (aceita dados parciais).
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-[#8c6b6d] hover:text-[#211a14] cursor-pointer"
            aria-label="Fechar modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Corpo rolável */}
        <form onSubmit={handleSubmit} className="flex flex-col flex-1 overflow-hidden">
          <div className="p-6 space-y-4 overflow-y-auto flex-1 text-xs">
            {/* Seleção da Turma */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 p-4 rounded-2xl bg-[#fff8f5] border border-[#eee0d6]">
              <div>
                <label className="font-bold text-[#5c3f42] block mb-1">
                  1. Selecionar Turma de Destino
                </label>
                <select
                  value={selectedClassroomId}
                  onChange={(e) => setSelectedClassroomId(e.target.value)}
                  className="w-full p-2.5 rounded-xl border border-[#eee0d6] bg-white font-semibold text-[#211a14]"
                >
                  <option value="">A definir (sem turma atribuída)</option>
                  {groupedClassrooms.map((group) => (
                    <optgroup key={group.label} label={group.label}>
                      {group.items.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name} — {c.enrolled}/{c.capacity} crianças
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </div>

              <div className="flex flex-col justify-center text-[11px] text-[#5c3f42] space-y-1">
                {selectedClassroom ? (
                  <>
                    <p className="font-bold text-[#211a14]">
                      {selectedClassroom.cycle} · Sala {selectedClassroom.room}
                    </p>
                    <p>
                      Educadora Titular:{' '}
                      <strong className="text-[#ed145b]">
                        {formatEducatorName(selectedClassroom.lead_teacher)}
                      </strong>
                    </p>
                    <p>
                      Lotação atual:{' '}
                      <strong>
                        {selectedClassroom.enrolled} / {selectedClassroom.capacity}
                      </strong>{' '}
                      ({availableSpots} vaga{availableSpots === 1 ? '' : 's'} livre
                      {availableSpots === 1 ? '' : 's'})
                    </p>
                  </>
                ) : (
                  <p>
                    As crianças serão registadas com turma <strong>&quot;A definir&quot;</strong> e podem ser alocadas depois.
                  </p>
                )}
              </div>
            </div>

            {exceedsCapacity && (
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 flex items-start gap-2 text-[11px]">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
                <span>
                  Atenção: está a matricular <strong>{readyRows.length}</strong> crianças nesta turma que possui{' '}
                  <strong>{availableSpots}</strong> vaga(s) livre(s). O sistema permitirá continuar se desejar.
                </span>
              </div>
            )}

            {/* Lista Rápida (Colar Nomes) */}
            <div className="border border-[#eee0d6] rounded-2xl overflow-hidden">
              <button
                type="button"
                onClick={() => setQuickListOpen((prev) => !prev)}
                className="w-full px-4 py-2.5 bg-[#fff8f5] flex items-center justify-between text-left font-bold text-[#211a14] hover:bg-[#faebe1]/60 cursor-pointer"
              >
                <span className="flex items-center gap-1.5">
                  <ClipboardList className="w-3.5 h-3.5 text-[#00a6c0]" />
                  <span>2. Colar Lista Rápida (opcional — um aluno por linha)</span>
                </span>
                <span className="text-[11px] text-[#00a6c0]">
                  {quickListOpen ? 'Ocultar' : 'Expandir'}
                </span>
              </button>

              {quickListOpen && (
                <div className="p-3.5 space-y-2 bg-white border-t border-[#eee0d6]">
                  <textarea
                    rows={3}
                    value={quickListText}
                    onChange={(e) => setQuickListText(e.target.value)}
                    placeholder={`Cole uma lista (apenas nomes ou separado por ";"):\nLucas Fernandes\nInês Baptista ; 2 anos ; Mateus Baptista ; Pai ; +244 923 456 789 ; mateus@exemplo.ao ; Lactose`}
                    className="w-full p-2.5 rounded-xl border border-[#eee0d6] text-xs font-mono focus:outline-none focus:border-[#fd9924]"
                  />
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="text-[10px] text-[#8c6b6d]">
                      Formato opcional: Nome ; Idade ; Encarregado ; Relação ; Telefone ; E-mail ; Alergias
                    </span>
                    <button
                      type="button"
                      onClick={handleParseQuickList}
                      className="px-3 py-1.5 rounded-xl bg-[#00a6c0] hover:bg-sky-700 text-white font-bold text-[11px] flex items-center gap-1 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Carregar para a Tabela</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Tabela Editável */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="font-bold text-[#211a14]">
                  3. Lista de Crianças para {selectedClassroom ? selectedClassroom.name : 'Turma A definir'} ({readyRows.length} preenchida{readyRows.length === 1 ? '' : 's'})
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleAddRows(1)}
                    className="px-2.5 py-1.5 rounded-lg bg-[#faebe1] hover:bg-[#f5dccb] text-[#5c3f42] font-bold text-[11px] flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>+1 Linha</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleAddRows(5)}
                    className="px-2.5 py-1.5 rounded-lg bg-white border border-[#eee0d6] hover:bg-[#fff8f5] text-[#211a14] font-bold text-[11px] cursor-pointer"
                  >
                    +5 Linhas
                  </button>
                  <button
                    type="button"
                    onClick={handleResetRows}
                    className="px-2.5 py-1.5 rounded-lg bg-white border border-[#eee0d6] hover:bg-rose-50 text-[#8c6b6d] hover:text-rose-700 font-bold text-[11px] cursor-pointer"
                  >
                    Limpar
                  </button>
                </div>
              </div>

              <div className="border border-[#eee0d6] rounded-2xl overflow-hidden">
                <div className="overflow-x-auto max-h-64 overflow-y-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#fff8f5] border-b border-[#eee0d6] text-[#5c3f42] font-bold uppercase text-[10px] sticky top-0 z-10">
                      <tr>
                        <th className="p-2 w-8">#</th>
                        <th className="p-2 min-w-[155px]">Nome da Criança *</th>
                        <th className="p-2 min-w-[90px]">Idade</th>
                        <th className="p-2 min-w-[135px]">Encarregado</th>
                        <th className="p-2 min-w-[125px]">Relação</th>
                        <th className="p-2 min-w-[135px]">Telefone Encarregado</th>
                        <th className="p-2 min-w-[150px]">E-mail Encarregado</th>
                        <th className="p-2 min-w-[115px]">Alergias</th>
                        <th className="p-2 w-8"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#eee0d6]">
                      {rows.map((row, idx) => (
                        <tr key={row.key} className="hover:bg-[#fff8f5]/70">
                          <td className="p-2 text-[10px] font-bold text-[#8c6b6d]">{idx + 1}</td>
                          <td className="p-1.5">
                            <input
                              type="text"
                              value={row.name}
                              onChange={(e) => updateRow(row.key, 'name', e.target.value)}
                              placeholder="Nome da criança"
                              className="w-full p-1.5 rounded-lg border border-[#eee0d6] bg-white text-xs"
                            />
                          </td>
                          <td className="p-1.5">
                            <input
                              type="text"
                              value={row.age}
                              onChange={(e) => updateRow(row.key, 'age', e.target.value)}
                              placeholder="Opcional"
                              className="w-full p-1.5 rounded-lg border border-[#eee0d6] bg-white text-xs"
                            />
                          </td>
                          <td className="p-1.5">
                            <input
                              type="text"
                              value={row.responsibleName}
                              onChange={(e) => updateRow(row.key, 'responsibleName', e.target.value)}
                              placeholder="Opcional"
                              className="w-full p-1.5 rounded-lg border border-[#eee0d6] bg-white text-xs"
                            />
                          </td>
                          <td className="p-1.5">
                            <select
                              value={row.guardianRelationship}
                              onChange={(e) => updateRow(row.key, 'guardianRelationship', e.target.value)}
                              aria-label={`Relação do encarregado linha ${idx + 1}`}
                              className="w-full p-1.5 rounded-lg border border-[#eee0d6] bg-white text-xs"
                            >
                              <option value="">A definir</option>
                              {GUARDIAN_RELATIONSHIP_OPTIONS.map((rel) => (
                                <option key={rel} value={rel}>
                                  {rel}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="p-1.5">
                            <input
                              type="tel"
                              value={row.guardianPhone}
                              onChange={(e) => updateRow(row.key, 'guardianPhone', e.target.value)}
                              placeholder="+244 9xx..."
                              aria-label={`Telefone do encarregado linha ${idx + 1}`}
                              className="w-full p-1.5 rounded-lg border border-[#eee0d6] bg-white text-xs"
                            />
                          </td>
                          <td className="p-1.5">
                            <input
                              type="email"
                              value={row.guardianEmail}
                              onChange={(e) => updateRow(row.key, 'guardianEmail', e.target.value)}
                              placeholder="Opcional"
                              className="w-full p-1.5 rounded-lg border border-[#eee0d6] bg-white text-xs"
                            />
                          </td>
                          <td className="p-1.5">
                            <input
                              type="text"
                              value={row.allergies}
                              onChange={(e) => updateRow(row.key, 'allergies', e.target.value)}
                              placeholder="Ex: Lactose"
                              className="w-full p-1.5 rounded-lg border border-[#eee0d6] bg-white text-xs"
                            />
                          </td>
                          <td className="p-1.5 text-center">
                            <button
                              type="button"
                              onClick={() => handleRemoveRow(row.key)}
                              aria-label="Remover linha"
                              className="p-1 text-[#8c6b6d] hover:text-rose-600 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            {errorMsg && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 flex items-start gap-2 text-[11px]">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span className="font-semibold">{errorMsg}</span>
              </div>
            )}
          </div>

          {/* Rodapé */}
          <div className="px-6 py-4 border-t border-[#eee0d6] bg-[#fff8f5] flex items-center justify-between gap-3 text-xs">
            <span className="text-[11px] text-[#5c3f42]">
              Campos opcionais em branco recebem &quot;Não informada&quot; / &quot;A definir&quot;. Duplicados na mesma turma são ignorados.
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 bg-white border border-[#eee0d6] text-[#5c3f42] rounded-xl font-bold cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={submitting || readyRows.length === 0}
                className="px-4 py-2 bg-[#fd9924] hover:bg-amber-600 text-white rounded-xl font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>
                  {submitting
                    ? 'A matricular...'
                    : `Matricular ${readyRows.length} Criança${readyRows.length === 1 ? '' : 's'}`}
                </span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
