/**
 * Recta is single-user: the API has exactly one fixed "household" and ignores the id the web app
 * still sends on some calls. This hook keeps those call sites working without any request.
 */
export const HOUSEHOLD_ID = '00000000-0000-4000-8000-000000000001';

const HOUSEHOLD = { id: HOUSEHOLD_ID, name: 'Pessoal', role: 'OWNER' as const };

export function useDefaultHousehold() {
  return { householdId: HOUSEHOLD_ID, household: HOUSEHOLD, isLoading: false };
}
