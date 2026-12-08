// Match fixture names as whole titles, preserving business meetings about tests.
export const testMeetingPattern = "^(test[-_ ]?meeting|smoke[-_ ]?test|e2e[-_ ]?test)([-_ ]*[0-9]+)*$";

export function businessMeeting(alias: 'm' | 'om' | 'sm') {
  return `trim(COALESCE(${alias}.title, '')) !~* '${testMeetingPattern}'`;
}
