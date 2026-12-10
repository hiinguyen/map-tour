import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { VillageLayout } from './components/VillageLayout';
import { VillagesPortalPage } from './pages/VillagesPortalPage';
import { HomePage } from './pages/HomePage';
import { HeritageListPage } from './pages/HeritageListPage';
import { APP_ROUTES } from './routes';

const MapPage = lazy(() => import('./pages/MapPage').then((m) => ({ default: m.MapPage })));
const Experience3DPage = lazy(() =>
  import('./pages/Experience3DPage').then((m) => ({ default: m.Experience3DPage })),
);
const AdminImportPage = lazy(() =>
  import('./pages/AdminImportPage').then((m) => ({ default: m.AdminImportPage })),
);
const AdminKmlImportPage = lazy(() =>
  import('./pages/AdminKmlImportPage').then((m) => ({ default: m.AdminKmlImportPage })),
);
const VillageEditPage = lazy(() =>
  import('./pages/VillageEditPage').then((m) => ({ default: m.VillageEditPage })),
);
const AdminSitesPage = lazy(() =>
  import('./pages/AdminSitesPage').then((m) => ({ default: m.AdminSitesPage })),
);
const AdminHeritageBuildingsPage = lazy(() =>
  import('./pages/AdminHeritageBuildingsPage').then((m) => ({ default: m.AdminHeritageBuildingsPage })),
);
const AdminGenericPage = lazy(() =>
  import('./pages/AdminGenericPage').then((m) => ({ default: m.AdminGenericPage })),
);
const AdminSurveyListPage = lazy(() =>
  import('./pages/AdminSurveyListPage').then((m) => ({ default: m.AdminSurveyListPage })),
);
const AdminSurveyEditPage = lazy(() =>
  import('./pages/AdminSurveyEditPage').then((m) => ({ default: m.AdminSurveyEditPage })),
);
const AdminResourceCategoriesPage = lazy(() =>
  import('./pages/AdminResourceCategoriesPage').then((m) => ({ default: m.AdminResourceCategoriesPage })),
);
const AdminResourcesListPage = lazy(() =>
  import('./pages/AdminResourcesListPage').then((m) => ({ default: m.AdminResourcesListPage })),
);
const AdminResourceCreatePage = lazy(() =>
  import('./pages/AdminResourceCreatePage').then((m) => ({ default: m.AdminResourceCreatePage })),
);
const AdminResourceDetailPage = lazy(() =>
  import('./pages/AdminResourceDetailPage').then((m) => ({ default: m.AdminResourceDetailPage })),
);
const AdminResourceTemplatesPage = lazy(() =>
  import('./pages/AdminResourceTemplatesPage').then((m) => ({ default: m.AdminResourceTemplatesPage })),
);
const AdminResourceImportPage = lazy(() =>
  import('./pages/AdminResourceImportPage').then((m) => ({ default: m.AdminResourceImportPage })),
);
const AdminResourceExportPage = lazy(() =>
  import('./pages/AdminResourceExportPage').then((m) => ({ default: m.AdminResourceExportPage })),
);
const AdminApiCatalogPage = lazy(() =>
  import('./pages/AdminApiCatalogPage').then((m) => ({ default: m.AdminApiCatalogPage })),
);
const VillageIntroductionPage = lazy(() =>
  import('./pages/VillageIntroductionPage').then((m) => ({ default: m.VillageIntroductionPage })),
);
const LandmarkDetailPage = lazy(() =>
  import('./pages/LandmarkDetailPage').then((m) => ({ default: m.LandmarkDetailPage })),
);
const ArchitectureHighlightsPage = lazy(() =>
  import('./pages/ArchitectureHighlightsPage').then((m) => ({ default: m.ArchitectureHighlightsPage })),
);
const WorkProfilePage = lazy(() =>
  import('./pages/WorkProfilePage').then((m) => ({ default: m.WorkProfilePage })),
);
const ContributeLandingPage = lazy(() =>
  import('./pages/ContributeLandingPage').then((m) => ({ default: m.ContributeLandingPage })),
);
const ContributeStartPage = lazy(() =>
  import('./pages/ContributeStartPage').then((m) => ({ default: m.ContributeStartPage })),
);
const ContributeWizardPage = lazy(() =>
  import('./pages/ContributeWizardPage').then((m) => ({ default: m.ContributeWizardPage })),
);
const LoginPage = lazy(() =>
  import('./pages/LoginPage').then((m) => ({ default: m.LoginPage })),
);
const RegisterPage = lazy(() =>
  import('./pages/RegisterPage').then((m) => ({ default: m.RegisterPage })),
);
const AccountPage = lazy(() =>
  import('./pages/AccountPage').then((m) => ({ default: m.AccountPage })),
);
const GovTenantsPage = lazy(() =>
  import('./pages/GovTenantsPage').then((m) => ({ default: m.GovTenantsPage })),
);
const AdminUsersListPage = lazy(() =>
  import('./pages/AdminUsersListPage').then((m) => ({ default: m.AdminUsersListPage })),
);
const AdminUserDetailPage = lazy(() =>
  import('./pages/AdminUserDetailPage').then((m) => ({ default: m.AdminUserDetailPage })),
);
const AdminTenantsPage = lazy(() =>
  import('./pages/AdminTenantsPage').then((m) => ({ default: m.AdminTenantsPage })),
);
const AdminRolesPage = lazy(() =>
  import('./pages/AdminRolesPage').then((m) => ({ default: m.AdminRolesPage })),
);
const AdminAuditPage = lazy(() =>
  import('./pages/AdminAuditPage').then((m) => ({ default: m.AdminAuditPage })),
);
const AdminWorksListPage = lazy(() =>
  import('./pages/AdminWorksListPage').then((m) => ({ default: m.AdminWorksListPage })),
);
const AdminWorkImportPage = lazy(() =>
  import('./pages/AdminWorkImportPage').then((m) => ({ default: m.AdminWorkImportPage })),
);
const AdminWorkReviewQueuePage = lazy(() =>
  import('./pages/AdminWorkReviewQueuePage').then((m) => ({
    default: m.AdminWorkReviewQueuePage,
  })),
);
const AdminWorkDetailPage = lazy(() =>
  import('./pages/AdminWorkDetailPage').then((m) => ({ default: m.AdminWorkDetailPage })),
);
const StaffLoginPage = lazy(() =>
  import('./pages/StaffLoginPage').then((m) => ({ default: m.StaffLoginPage })),
);
const StaffDashboardPage = lazy(() =>
  import('./pages/StaffDashboardPage').then((m) => ({ default: m.StaffDashboardPage })),
);
const StaffNotFoundPage = lazy(() =>
  import('./pages/StaffNotFoundPage').then((m) => ({ default: m.StaffNotFoundPage })),
);

export function App() {
  return (
    <div className="app">
      {/* Decorated paper ground for the whole document. Fixed to the viewport
          and sized with `cover`, so it fills the window on every aspect ratio
          instead of leaving the page floating on a flat colour once the
          content scrolls past the first screen. */}
      <div className="app-backdrop" aria-hidden="true" />
      {/* Paper tooth over the whole document: fixed and non-interactive so the
          texture composites once instead of repainting as the page scrolls. */}
      <div className="motif-grain" aria-hidden="true" />
      <Suspense fallback={<p className="app__route-loading">Đang tải...</p>}>
        <Routes>
          <Route path="/" element={<VillagesPortalPage />} />
          <Route path="/dang-nhap" element={<LoginPage />} />
          <Route path="/dang-ky" element={<RegisterPage />} />
          <Route path="/tai-khoan" element={<AccountPage />} />
          <Route path="/tai-khoan/bao-mat" element={<AccountPage initialTab="security" />} />
          <Route path="/tai-khoan/*" element={<AccountPage />} />
          <Route path="/quan-ly/to-chuc" element={<GovTenantsPage />} />
          <Route path="/quan-ly/*" element={<GovTenantsPage />} />
          <Route path="/lang/:villageSlug" element={<VillageLayout />}>
            <Route index element={<HomePage />} />
            <Route path={APP_ROUTES.villageIntroduction} element={<VillageIntroductionPage />} />
            <Route path="map" element={<MapPage />} />
            <Route path="di-san" element={<HeritageListPage />} />
            <Route path="di-san/:landmarkId" element={<LandmarkDetailPage />} />
            <Route path={APP_ROUTES.architecture} element={<ArchitectureHighlightsPage />} />
            <Route path={`${APP_ROUTES.work}/:workId`} element={<WorkProfilePage />} />
            <Route path="360" element={<Experience3DPage />} />
            <Route path={APP_ROUTES.contribute} element={<ContributeLandingPage />} />
            <Route path={`${APP_ROUTES.contribute}/moi/:formKey`} element={<ContributeStartPage />} />
            <Route path={`${APP_ROUTES.contribute}/ho-so/:recordId`} element={<ContributeWizardPage />} />
            <Route
              path={`${APP_ROUTES.contribute}/tiep-tuc`}
              element={<Navigate to={`../${APP_ROUTES.contribute}`} replace />}
            />
          </Route>
          <Route path="/admin" element={<StaffDashboardPage />} />
          <Route path="/admin/login" element={<StaffLoginPage />} />
          <Route path="/admin/import" element={<AdminImportPage />} />
          <Route path="/admin/kml" element={<AdminKmlImportPage />} />
          <Route path="/admin/villages" element={<VillageEditPage />} />
          <Route path="/admin/sites" element={<AdminSitesPage />} />
          <Route path="/admin/heritage-buildings" element={<AdminHeritageBuildingsPage />} />
          <Route path="/admin/data" element={<AdminGenericPage />} />
          <Route path="/admin/surveys" element={<AdminSurveyListPage />} />
          <Route path="/admin/surveys/:surveyId" element={<AdminSurveyEditPage />} />
          <Route path="/admin/resource-categories" element={<AdminResourceCategoriesPage />} />
          <Route path="/admin/resources" element={<AdminResourcesListPage />} />
          <Route path="/admin/resources/new" element={<AdminResourceCreatePage />} />
          <Route path="/admin/resources/:resourceId" element={<AdminResourceDetailPage />} />
          <Route path="/admin/resource-import" element={<AdminResourceImportPage />} />
          <Route path="/admin/resource-export" element={<AdminResourceExportPage />} />
          <Route path="/admin/resource-templates" element={<AdminResourceTemplatesPage />} />
          <Route path="/admin/api-catalog" element={<AdminApiCatalogPage />} />
          <Route path="/admin/cong-trinh" element={<AdminWorksListPage />} />
          <Route path="/admin/cong-trinh/nhap" element={<AdminWorkImportPage />} />
          <Route path="/admin/cong-trinh/duyet" element={<AdminWorkReviewQueuePage />} />
          <Route path="/admin/cong-trinh/:workId" element={<AdminWorkDetailPage />} />
          <Route path="/admin/users" element={<AdminUsersListPage />} />
          <Route path="/admin/users/:userId" element={<AdminUserDetailPage />} />
          <Route path="/admin/tenants" element={<AdminTenantsPage />} />
          <Route path="/admin/roles" element={<AdminRolesPage />} />
          <Route path="/admin/audit" element={<AdminAuditPage />} />
          <Route path="/admin/*" element={<StaffNotFoundPage />} />
        </Routes>
      </Suspense>
    </div>
  );
}

