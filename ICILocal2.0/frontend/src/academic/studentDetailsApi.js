import { apiRequest } from '../api.js';

export const studentPath = id => `/api/students/${id}`;
export const saveStudentDetails = (id, input) => apiRequest(`${studentPath(id)}/details`, { method: 'PUT', body: JSON.stringify(input) });

const text = value => value ?? '';
const blankToNull = value => value.trim() || null;
export const addressParts = ['street', 'barangay', 'city', 'province', 'postalCode'];
export const addressText = address => addressParts.map(part => address?.[part]).filter(Boolean).join(', ');
/** Changing one of these needs a reason. The server applies the same rule. */
export const identityFields = ['firstName', 'middleName', 'lastName', 'suffix', 'birthDate', 'sex', 'lrn'];
export const emptyGuardian = () => ({ fullName: '', relationship: '', phone: '', address: '', primaryContact: false });

/** The stored record as form values, where nothing is null. */
export function detailsForm(record) {
  return {
    firstName: text(record.first_name), middleName: text(record.middle_name), lastName: text(record.last_name), suffix: text(record.suffix),
    birthDate: text(record.birth_date), sex: text(record.sex), lrn: text(record.lrn), phone: text(record.phone), email: text(record.email),
    address: Object.fromEntries(addressParts.map(part => [part, text(record.address?.[part])])),
    previousSchoolName: text(record.previous_school_name), previousSchoolId: text(record.previous_school_id), previousSchoolAddress: text(record.previous_school_address),
    guardians: (record.guardians ?? []).map(guardian => ({
      fullName: text(guardian.full_name), relationship: text(guardian.relationship), phone: text(guardian.phone), address: text(guardian.address), primaryContact: Boolean(guardian.is_primary), storedPrimary: Boolean(guardian.is_primary),
    })),
  };
}

const guardianInput = guardian => ({
  fullName: guardian.fullName.trim(), relationship: guardian.relationship.trim(), phone: blankToNull(guardian.phone), address: blankToNull(guardian.address), primaryContact: guardian.primaryContact,
});
// A blank contact marked primary counts, so it is pointed out instead of dropped along with the primary mark.
const filledIn = guardian => Boolean(guardian.fullName || guardian.relationship || guardian.phone || guardian.address || guardian.primaryContact);

/** Removing the primary contact gives the mark back to the contact that has it on record, if that one is still listed. */
export function withoutGuardian(guardians, index) {
  const rest = guardians.filter((_, at) => at !== index);
  return guardians[index].primaryContact ? rest.map(guardian => ({ ...guardian, primaryContact: Boolean(guardian.storedPrimary) })) : rest;
}

/** Form values as the API takes them: trimmed, blanks as null, and contacts nobody filled in left out. */
export function detailsInput(form) {
  const { address, guardians, ...fields } = form;
  return {
    ...Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, blankToNull(value)])),
    address: Object.fromEntries(addressParts.map(part => [part, blankToNull(address[part])])),
    guardians: guardians.map(guardianInput).filter(filledIn),
  };
}

const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

/** `correctApplications` also copies the identity to the student's applications, which is an identity change too. */
export function compareDetails(form, record, correctApplications = false) {
  const input = detailsInput(form);
  const before = detailsInput(detailsForm(record));
  return { form, input, before, dirty: correctApplications || !same(input, before), identityChanged: correctApplications || identityFields.some(field => input[field] !== before[field]) };
}

const today = () => new Date().toLocaleDateString('en-CA');
const shortPhone = phone => phone && phone.replace(/[^0-9]/g, '').length < 7;
const phoneMessage = 'Enter a valid contact number (at least 7 digits).';

export const changeStudentStanding = (student, archive, reason) => apiRequest(`${studentPath(student.id)}/${archive ? 'archive' : 'restore'}`,
  { method: 'POST', body: JSON.stringify({ version: student.version, reason }) });

/** Messages by field name, with the same limits as the application forms. Old gaps do not block an unrelated correction. */
export function detailsErrors({ form, input, before, identityChanged }, reason) {
  const errors = {};
  if (!input.firstName) errors.firstName = 'Enter the first name.';
  if (!input.lastName) errors.lastName = 'Enter the last name.';
  if (!input.birthDate) errors.birthDate = 'Enter the birth date.';
  else if (input.birthDate >= today()) errors.birthDate = 'The birth date must be before today.';
  if (input.lrn && !/^[0-9]{12}$/.test(input.lrn)) errors.lrn = 'LRN must be exactly 12 digits.';
  if (input.phone !== before.phone && shortPhone(input.phone)) errors.phone = phoneMessage;
  if (input.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email)) errors.email = 'Enter a valid email address.';
  if (!same(input.address, before.address) && addressParts.some(part => input.address[part])) {
    for (const [part, label] of [['street', 'street'], ['barangay', 'barangay'], ['city', 'city or municipality'], ['province', 'province']]) {
      if (!input.address[part]) errors[part] = `Enter the ${label}, or leave the whole address blank.`;
    }
  }
  // Checked by form row, so a message stays next to its own contact.
  form.guardians.map(guardianInput).forEach((guardian, index) => {
    if (!filledIn(guardian)) return;
    if (!guardian.fullName) errors[`guardian${index}Name`] = 'Enter the name, or remove this contact.';
    if (!guardian.relationship) errors[`guardian${index}Relationship`] = 'Enter the relationship.';
    if (shortPhone(guardian.phone) && !before.guardians.some(old => old.phone === guardian.phone)) errors[`guardian${index}Phone`] = phoneMessage;
  });
  if (identityChanged && !reason.trim()) errors.reason = 'Give a reason for this change.';
  return errors;
}
