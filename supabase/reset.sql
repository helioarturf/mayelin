-- ============================================================================
-- Jardim Escola da Mayelin - Script de Reset do Banco de Dados (PostgreSQL / Supabase)
-- Execute no SQL Editor do Supabase caso pretenda zerar os dados manualmente.
-- ============================================================================

-- OPÇÃO A (RECOMENDADA): Limpar todos os registos de alunos, turmas e dados
-- operacionais, mantendo as contas administrativas e de equipa em portal_users.
-- ----------------------------------------------------------------------------
-- begin;
-- truncate table
--   public.portal_notifications,
--   public.push_subscriptions,
--   public.routine_logs,
--   public.attendance_records,
--   public.child_observations,
--   public.pickup_authorizations,
--   public.digital_consents,
--   public.portal_messages,
--   public.pedagogical_incidents,
--   public.lesson_plans,
--   public.financial_records,
--   public.financial_expenses,
--   public.announcements,
--   public.visit_appointments,
--   public.students,
--   public.classrooms
--   restart identity cascade;
-- delete from public.portal_users where role = 'pais';
-- delete from public.portal_config where key in ('guardian_relationships_map', 'guardian_phones_map');
-- commit;

-- OPÇÃO B (RESET TOTAL): Zerar 100% de todas as tabelas, incluindo utilizadores
-- (após executar, o portal voltará ao ecrã inicial de configuração de Admin).
-- ----------------------------------------------------------------------------
begin;
truncate table
  public.portal_notifications,
  public.push_subscriptions,
  public.routine_logs,
  public.attendance_records,
  public.child_observations,
  public.pickup_authorizations,
  public.digital_consents,
  public.portal_messages,
  public.pedagogical_incidents,
  public.lesson_plans,
  public.financial_records,
  public.financial_expenses,
  public.announcements,
  public.visit_appointments,
  public.students,
  public.classrooms,
  public.portal_users,
  public.portal_config
  restart identity cascade;
commit;
