import { useResource } from '../EnrollmentWorkspace.jsx';
import { addressParts, addressText } from '../academic/studentDetailsApi.js';

const plain = value => (value ?? '').toLowerCase().replace(/[.,]/g, ' ').trim().replace(/\s+/g, ' ');
const digits = phone => (phone ?? '').replace(/[^0-9]/g, '').slice(-10); // the same number with 0 or +63 in front

/** What the family gave on the application and the student record shows differently. Blanks and spelling of the same value do not count. */
function givenDifferently(profile, student) {
  const suffix = plain(profile?.suffix);
  // Acceptance leaves out an unknown suffix and one that the name already ends with, so neither is a difference.
  const usable = /^(jr|sr|ii|iii|iv|v|vi|vii|viii)$/.test(suffix) && ![student.first_name, student.last_name].some(name => plain(name).split(' ').at(-1) === suffix);
  const address = profile?.address;
  return {
    suffix: usable && suffix !== plain(student.suffix) ? profile.suffix : '',
    sex: plain(profile?.sex) && plain(profile.sex) !== plain(student.sex) ? profile.sex : '',
    address: addressParts.some(part => plain(address?.[part]) && plain(address[part]) !== plain(student.address?.[part])) ? addressText(address) : '',
    guardians: (profile?.guardians ?? []).filter(given => !(student.guardians ?? []).some(stored => plain(stored.full_name) === plain(given.fullName)
      && plain(stored.relationship) === plain(given.relationship) && (!digits(given.phone) || digits(given.phone) === digits(stored.phone)))),
  };
}

/**
 * Suffix, sex, address and guardians for one application. Before linking they come from the application. After linking the
 * student record is the source, because a registrar may have corrected it, and `given` holds what the application says differently.
 */
export function useFamilyDetails(studentId, profile) {
  const student = useResource(studentId ? `/api/students/${studentId}` : null);
  if (student.data) return {
    suffix: student.data.suffix, sex: student.data.sex, address: addressText(student.data.address), loading: false, note: '',
    guardians: (student.data.guardians ?? []).map(row => ({ fullName: row.full_name, relationship: row.relationship, phone: row.phone, primaryContact: row.is_primary })),
    // Staff made this application by moving the student to a new term, so the family gave nothing on it.
    given: profile?.reenrolledFrom ? undefined : givenDifferently(profile, student.data),
  };
  return {
    suffix: profile?.suffix, sex: profile?.sex, address: addressText(profile?.address), guardians: profile?.guardians ?? [], loading: student.loading,
    // For example when another campus keeps the student record.
    note: student.error ? 'The student record could not be opened, so the suffix, sex, address and guardians shown are from the application.' : '',
  };
}
