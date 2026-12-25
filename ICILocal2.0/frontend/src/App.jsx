import { Navigate, Outlet, Route, Routes, useLocation, useSearchParams } from 'react-router';
import DuplicateRecords from './DuplicateRecords.jsx';
import AttendanceScreen from './enrollment/AttendanceScreen.jsx';
import AccountSecurity from './AccountSecurity.jsx';
import StaffAccounts from './UserAccounts.jsx';
import AcademicSetup from './AcademicSetup.jsx';
import EnrollmentWorkspace,{SectionConfiguration} from './EnrollmentWorkspace.jsx';
import {EnrollmentWorkspace as IntakeWorkspace} from './enrollment/EnrollmentScreens.jsx';
import ApplicantsScreen from './enrollment/ApplicantsScreen.jsx';
import ApplicationCorrection from './enrollment/ApplicationCorrection.jsx';
import EnrollmentSubmission from './enrollment/EnrollmentSubmission.jsx';
import AdvisoryClass from './academic/AdvisoryClass.jsx';
import DesignSystem from './components/DesignSystem.jsx';
import GradeEntry from './academic/GradeEntry.jsx';
import AcademicAssignments from './academic/AcademicAssignments.jsx';
import AcademicHistory from './academic/AcademicHistory.jsx';
import IncompleteGrades from './academic/IncompleteGrades.jsx';
import GradeFinalization from './academic/GradeFinalization.jsx';
import GradeApprovals from './academic/GradeApprovals.jsx';
import GradeCorrections from './academic/GradeCorrections.jsx';
import WithdrawalsWorkspace from './academic/WithdrawalsWorkspace.jsx';
import StudentMonitoring from './academic/StudentMonitoring.jsx';
import { AtRiskReports, GuidanceRecords } from './reporting/GuidanceWorkspace.jsx';
import StudentProfiles from './reporting/StudentProfiles.jsx';
import LegacyImports from './imports/LegacyImports.jsx';
import AuditLog from './admin/AuditLog.jsx';
import SystemSettings from './admin/SystemSettings.jsx';
import { LoginPage } from './Auth.jsx';
import { useAuth } from './auth/AuthContext.jsx';
import { AppShell } from './components/AppShell.jsx';
import { AccessDenied, NotFound, Placeholder, StandaloneNotFound } from './components/StatusPages.jsx';
import { firstAllowedPath, legacyRoutes, pages } from './routes/routeConfig.js';
import AssignedClasses from './academic/AssignedClasses.jsx';
import EnrollmentRecords from './enrollment/EnrollmentRecords.jsx';
import ReturningStudents from './enrollment/ReturningStudents.jsx';
import ReportingMonitoring from './enrollment/ReportingMonitoring.jsx';
import ClassRecords from './academic/ClassRecords.jsx';
import CashierRoster from './cashiering/CashierRoster.jsx';
import DailyAttendance from './academic/DailyAttendance.jsx';
import HonorRoll from './reporting/HonorRoll.jsx';
import OfficialDocuments from './documents/OfficialDocuments.jsx';
import CutoverReconciliation from './imports/CutoverReconciliation.jsx';

// Screens added from Sprint 2 on register here by path. Anything not listed falls through to the
// original chain below, so new screens stay out of that ternary and merge without conflicts.
const screenByPath = {
  '/academic/class-list': <AssignedClasses />,
  '/enrollment/academic-records': <EnrollmentRecords />,
  '/enrollment/re-enrollment': <ReturningStudents />,
  '/enrollment/reporting-monitoring': <ReportingMonitoring />,
  '/academic/class-records': <ClassRecords />,
  '/cashiering/students': <CashierRoster />,
  '/academic/daily-attendance': <DailyAttendance />,
  '/reporting/honor-roll': <HonorRoll />,
  '/documents/official': <OfficialDocuments />,
  '/migration/reconciliation': <CutoverReconciliation />,
};

function RequireAuth() {
  const { isAuthenticated,loading,user } = useAuth();
  const location = useLocation();
  if(loading)return <p role="status">Checking staff session…</p>;
  if(isAuthenticated&&user?.passwordChangeRequired&&location.pathname!=='/account/security')return <Navigate to="/account/security" replace/>;
  return isAuthenticated ? <Outlet /> : <Navigate to="/sign-in" replace state={{ from: location }} />;
}

function RoleGate({ allowedRoles, children }) {
  const { roles } = useAuth();
  const { pathname } = useLocation();
  // Tell the access-denied screen which page was asked for and which roles may open it.
  return allowedRoles.some(role => roles.includes(role)) ? children : <Navigate to="/access-denied" replace state={{ from: pathname, allowedRoles }} />;
}

function HomeRedirect() {
  const { roles } = useAuth();
  return <Navigate to={firstAllowedPath(roles)} replace />;
}

/** A retired screen's URL, sent on to the matching view of the Applicants list. */
function LegacyRedirect({ search }) {
  const [params] = useSearchParams();
  return <Navigate to={{ pathname: '/enrollment/queue', search: `?${new URLSearchParams(search(params))}` }} replace />;
}

/** Unknown paths: inside the shell when signed in, the standalone card when signed out. */
function UnknownPath() {
  const { isAuthenticated, loading } = useAuth();
  if (loading) return <p role="status">Checking staff session…</p>;
  return isAuthenticated ? <AppShell><NotFound /></AppShell> : <StandaloneNotFound />;
}

/** A public enrollment page; signed-in staff see it inside the shell like every other screen. */
function PublicPage({ page: Page }) {
  const { isAuthenticated, loading } = useAuth();
  if (loading) return <p role="status">Checking staff session…</p>;
  return isAuthenticated ? <AppShell><Page /></AppShell> : <Page standalone />;
}

export default function App() {
  return <Routes>
    <Route path="/login" element={<Navigate to="/sign-in" replace />} />
    <Route path="/sign-in" element={<LoginPage />} />
    <Route path="/apply" element={<PublicPage page={EnrollmentSubmission} />} />
    <Route path="/apply/correct" element={<PublicPage page={ApplicationCorrection} />} />
    <Route element={<RequireAuth />}>
      <Route element={<AppShell />}>
        <Route index element={<HomeRedirect />} />
        <Route path="/access-denied" element={<AccessDenied />} />
        <Route path="/enrollment/applicants/:applicationId" element={<RoleGate allowedRoles={['admin','registrar']}><IntakeWorkspace screen="details"/></RoleGate>}/>
        <Route path="/account/security" element={<AccountSecurity />}/>
        {legacyRoutes.map(route => <Route key={route.path} path={route.path} element={<RoleGate allowedRoles={route.allowedRoles}><LegacyRedirect search={route.search} /></RoleGate>}/>)}
        {pages.filter(page=>page.path!=='/account/security').map(page => <Route key={page.path} path={page.path} element={
          <RoleGate allowedRoles={page.allowedRoles}>{screenByPath[page.path]??(page.path==='/enrollment/duplicate'?<DuplicateRecords />:page.path==='/account/security'?<AccountSecurity />:page.path==='/administration/users'?<StaffAccounts />:page.path==='/administration/system-settings'?<SystemSettings />:page.path==='/administration/audit-log'?<AuditLog />:page.path==='/setup'?<AcademicSetup />:page.path==='/academic/assignments'?<AcademicAssignments />:page.path==='/academic/grade-entry'?<GradeEntry />:page.path==='/academic/incomplete-grades'?<IncompleteGrades />:page.path==='/academic/finalize-grades'?<GradeFinalization />:page.path==='/academic/grade-approvals'?<GradeApprovals />:page.path==='/design-system'?<DesignSystem />:page.path==='/enrollment/queue'?<ApplicantsScreen />:page.path==='/enrollment/intake'?<IntakeWorkspace screen="intake" />:page.path==='/enrollment/submission'?<EnrollmentSubmission />:page.path==='/enrollment/attendance'?<AttendanceScreen />:page.path==='/enrollment/enrolled'?<EnrollmentWorkspace mode="allocation" />:page.path==='/enrollment/sections'?<SectionConfiguration />:page.path==='/academic/advisory'?<AdvisoryClass />:page.path==='/academic/student-monitoring'?<StudentMonitoring />:page.path==='/academic/registrar-records'?<AcademicHistory />:page.path==='/academic/progress-reports'?<GradeCorrections />:page.path==='/academic/withdrawal-approvals'?<WithdrawalsWorkspace mode="approvals" />:page.path==='/cashiering/clearances'?<WithdrawalsWorkspace mode="clearances" />:page.path==='/reporting/guidance'?<GuidanceRecords />:page.path==='/reporting/student-profiles'?<StudentProfiles />:page.path==='/reporting/reports'?<AtRiskReports />:page.path==='/migration/legacy-imports'?<LegacyImports />:<Placeholder page={page} />)}</RoleGate>
        } />)}
      </Route>
    </Route>
    <Route path="*" element={<UnknownPath />} />
  </Routes>;
}