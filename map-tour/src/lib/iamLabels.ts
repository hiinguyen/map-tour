import { IamApiError } from './auth';

/**
 * Plain Vietnamese labels for every IAM permission, business role, admin profile,
 * status, action, and error code. No raw technical codes are shown as user-facing labels.
 */

export const PERMISSION_LABELS: Readonly<Record<string, string>> = {
  // Hồ sơ cá nhân
  'profile.V': 'Xem hồ sơ cá nhân',
  'profile.C': 'Tạo hồ sơ cá nhân',
  'profile.U': 'Cập nhật hồ sơ cá nhân',

  // Làng & địa điểm
  'village.V': 'Xem thông tin làng và di sản',
  'village.C': 'Nhập / tạo mới dữ liệu làng',
  'village.U': 'Chỉnh sửa làng, điểm tham quan, công trình',
  'village.A': 'Duyệt dữ liệu làng',

  // Tài nguyên du lịch
  'resource.V': 'Xem danh sách và chi tiết tài nguyên',
  'resource.C': 'Tạo mới và nhập lô tài nguyên',
  'resource.U': 'Chỉnh sửa thông tin tài nguyên',
  'resource.A': 'Xác minh, trả lại và lưu trữ tài nguyên',
  'resource.P': 'Công bố tài nguyên (chờ mở khoá quy tắc)',
  'resource.E': 'Xuất Excel danh sách tài nguyên',

  // Đóng góp cộng đồng
  'contribution.V': 'Xem hồ sơ đóng góp của người dân',
  'contribution.C': 'Gửi hồ sơ đóng góp thông tin',
  'contribution.U': 'Chỉnh sửa nội dung và danh mục hồ sơ đóng góp',
  'contribution.A': 'Duyệt, trả lại hoặc từ chối hồ sơ đóng góp',

  // Media
  'media.V': 'Xem ảnh và tài liệu minh chứng',
  'media.C': 'Tải lên ảnh và tài liệu',
  'media.U': 'Chỉnh sửa hoặc gỡ ảnh và tài liệu',
  'media.A': 'Duyệt media',
  'media.P': 'Công bố media (chờ mở khoá quy tắc)',

  // Danh mục tài nguyên
  'category.V': 'Xem cây danh mục tài nguyên',
  'category.C': 'Tạo mới danh mục tài nguyên',
  'category.U': 'Chỉnh sửa, ngừng dùng và khôi phục danh mục',

  // Tổ chức / đối tác (Tenant)
  'tenant.V': 'Xem danh sách và chi tiết tổ chức đối tác',
  'tenant.A': 'Duyệt, từ chối và đình chỉ tổ chức đối tác',
  'tenant.U': 'Cập nhật hồ sơ và quản lý thành viên tổ chức',

  // Người dùng & phân quyền (IAM)
  'iam_user.V': 'Xem danh sách và chi tiết tài khoản người dùng',
  'iam_user.U': 'Khoá, mở khoá, vô hiệu hoá và thu hồi phiên người dùng',
  'iam_user.U_admin': 'Quản lý tài khoản quản trị viên khác (đặc quyền Chủ sở hữu)',
  'iam_role.V': 'Xem danh mục vai trò nghiệp vụ',
  'iam_role.U': 'Gán và thu hồi vai trò nghiệp vụ',
  'iam_grant.V': 'Xem lịch sử cấp quyền quản trị',
  'iam_grant.C': 'Cấp quyền quản trị cho tài khoản khác (đặc quyền Chủ sở hữu)',
  'iam_grant.U': 'Thu hồi quyền quản trị (đặc quyền Chủ sở hữu)',
  'iam_profile.V': 'Xem các hồ sơ quyền quản trị',
  'iam_profile.C': 'Tạo hồ sơ quyền quản trị tuỳ biến (đặc quyền Chủ sở hữu)',
  'iam_profile.U': 'Sửa, lưu trữ và khôi phục hồ sơ quản trị (đặc quyền Chủ sở hữu)',

  // Nhật ký & cấu hình & API
  'audit.V': 'Xem nhật ký hoạt động quản trị',
  'config.V': 'Xem cấu hình hệ thống',
  'config.C': 'Tạo cấu hình hệ thống',
  'config.U': 'Cập nhật cấu hình hệ thống',
  'api_catalog.V': 'Xem danh mục và tài liệu API',

  // Thương mại & AI (khai báo theo SRS Ch.8)
  'store.V': 'Xem gian hàng',
  'store.C': 'Tạo gian hàng',
  'store.U': 'Cập nhật gian hàng',
  'store.A': 'Duyệt gian hàng',
  'product.V': 'Xem sản phẩm',
  'product.C': 'Tạo sản phẩm',
  'product.U': 'Cập nhật sản phẩm',
  'product.A': 'Duyệt sản phẩm',
  'service.V': 'Xem dịch vụ',
  'service.C': 'Tạo dịch vụ',
  'service.U': 'Cập nhật dịch vụ',
  'service.A': 'Duyệt dịch vụ',
  'tour.V': 'Xem tour du lịch',
  'tour.C': 'Tạo tour du lịch',
  'tour.U': 'Cập nhật tour du lịch',
  'tour.A': 'Duyệt tour du lịch',
  'booking.V': 'Xem đơn đặt dịch vụ',
  'payment.V': 'Xem giao dịch thanh toán',
  'review.V': 'Xem đánh giá',
  'review.A': 'Kiểm duyệt đánh giá',
  'forecast.V': 'Xem dự báo và khuyến nghị',
  'assessment.V': 'Xem đánh giá tiềm năng',
  'txn_report.V': 'Xem báo cáo giao dịch',
  'txn_report.E': 'Xuất báo cáo giao dịch',
  'dataset.V': 'Xem bộ dữ liệu AI',
  'dataset.C': 'Tạo bộ dữ liệu AI',
  'dataset.U': 'Cập nhật bộ dữ liệu AI',
  'ai_model.V': 'Xem mô hình AI',
  'ai_model.C': 'Tạo mô hình AI',
  'ai_model.U': 'Cập nhật mô hình AI',
};

const SCOPE_LABELS: Readonly<Record<string, string>> = {
  public: 'công khai',
  own: 'của bản thân',
  tenant: 'trong tổ chức',
  village: 'theo làng',
  global: 'toàn hệ thống',
  provider: 'nhà cung cấp',
  related: 'liên quan',
};

export function formatPermissionLabel(rawCode: string): string {
  const [base, scope] = rawCode.split('@');
  const label = PERMISSION_LABELS[base] ?? 'Quyền truy cập chức năng';
  if (scope && SCOPE_LABELS[scope]) {
    return `${label} (${SCOPE_LABELS[scope]})`;
  }
  return label;
}

export const DANGEROUS_PERMISSION_CODES = new Set<string>([
  'iam_grant.V',
  'iam_grant.C',
  'iam_grant.U',
  'iam_profile.V',
  'iam_profile.C',
  'iam_profile.U',
  'iam_user.U_admin',
]);

export function isDangerousPermission(code: string): boolean {
  return /^(iam_grant\.|iam_profile\.|iam_user\.U_admin$)/.test(code);
}

/**
 * Grouped permission choices for Owner when creating/editing custom admin profiles.
 * Includes a dedicated "Nhóm quyền đặc quyền" section so Owner can see & test the
 * dangerous-permission warning cleanly if selected.
 */
export const PROFILE_PERMISSION_GROUPS: ReadonlyArray<{
  group: string;
  dangerous?: boolean;
  codes: readonly string[];
}> = [
  {
    group: 'Làng & di sản',
    codes: ['village.V', 'village.C', 'village.U', 'village.A'],
  },
  {
    group: 'Tài nguyên du lịch',
    codes: ['resource.V', 'resource.C', 'resource.U', 'resource.A', 'resource.E'],
  },
  {
    group: 'Hồ sơ đóng góp cộng đồng',
    codes: ['contribution.V', 'contribution.U', 'contribution.A'],
  },
  {
    group: 'Ảnh & tài liệu minh chứng',
    codes: ['media.V', 'media.C', 'media.U', 'media.A'],
  },
  {
    group: 'Danh mục tài nguyên',
    codes: ['category.V', 'category.C', 'category.U'],
  },
  {
    group: 'Tổ chức & đối tác',
    codes: ['tenant.V', 'tenant.A', 'tenant.U'],
  },
  {
    group: 'Người dùng, vai trò & nhật ký',
    codes: ['iam_user.V', 'iam_user.U', 'iam_role.V', 'iam_role.U', 'audit.V', 'api_catalog.V'],
  },
  {
    group: 'Cấu hình hệ thống & dữ liệu AI',
    codes: ['config.V', 'config.C', 'config.U', 'dataset.V', 'dataset.C', 'dataset.U', 'ai_model.V', 'ai_model.C', 'ai_model.U'],
  },
  {
    group: 'Quyền đặc quyền (chỉ dành cho Chủ sở hữu)',
    dangerous: true,
    codes: ['iam_user.U_admin', 'iam_grant.C', 'iam_grant.U', 'iam_profile.C', 'iam_profile.U'],
  },
];

export const ROLE_LABELS: Readonly<Record<string, string>> = {
  ROLE_TOURIST: 'Du khách',
  ROLE_RESIDENT: 'Người dân địa phương',
  ROLE_MERCHANT: 'Hộ kinh doanh / HTX',
  ROLE_TOUR_OPERATOR: 'Đơn vị lữ hành',
  ROLE_GOV_OFFICER: 'Cơ quan quản lý',
  ROLE_ADMIN: 'Quản trị viên',
};

export function formatRoleLabel(code: string): string {
  return ROLE_LABELS[code] ?? code;
}

export const ADMIN_PROFILE_LABELS: Readonly<Record<string, string>> = {
  OWNER: 'Chủ sở hữu hệ thống',
  SYSTEM_ADMIN: 'Quản trị hệ thống',
  CONTENT_MODERATOR: 'Kiểm duyệt nội dung',
  DATA_EDITOR: 'Biên tập viên dữ liệu',
  DATA_AI_OPERATOR: 'Vận hành dữ liệu & AI',
};

export function formatAdminProfileLabel(code: string, fallbackName?: string): string {
  return ADMIN_PROFILE_LABELS[code] ?? fallbackName ?? code;
}

export const USER_STATUS_LABELS: Readonly<Record<string, string>> = {
  active: 'Đang hoạt động',
  locked: 'Đang bị khoá',
  deactivated: 'Đã vô hiệu hoá',
};

export const TENANT_KIND_LABELS: Readonly<Record<string, string>> = {
  merchant: 'Hộ kinh doanh / HTX',
  tour_operator: 'Đơn vị lữ hành',
};

export const TENANT_STATUS_LABELS: Readonly<Record<string, string>> = {
  pending: 'Chờ duyệt',
  active: 'Đang hoạt động',
  rejected: 'Bị từ chối',
  suspended: 'Đình chỉ',
};

export const TENANT_MEMBER_ROLE_LABELS: Readonly<Record<string, string>> = {
  owner: 'Chủ đơn vị',
  manager: 'Quản lý',
  collaborator: 'Cộng tác viên',
};

export const AUDIT_OUTCOME_LABELS: Readonly<Record<string, string>> = {
  success: 'Thành công',
  denied: 'Bị từ chối',
  failed: 'Thất bại',
};

export const AUDIT_TARGET_TYPE_LABELS: Readonly<Record<string, string>> = {
  user: 'Tài khoản người dùng',
  session: 'Phiên đăng nhập',
  admin_grant: 'Quyền quản trị',
  admin_profile: 'Hồ sơ quyền quản trị',
  tenant: 'Tổ chức / đối tác',
  tenant_membership: 'Thành viên tổ chức',
  contribution: 'Hồ sơ người dân gửi',
  resource: 'Tài nguyên du lịch',
  category: 'Danh mục tài nguyên',
  resource_import: 'Lô nhập tài nguyên',
  resource_export: 'Xuất Excel tài nguyên',
  heritage_building: 'Công trình di sản',
  site: 'Điểm tham quan',
  village: 'Làng nghề',
  media: 'Ảnh và minh chứng',
  api_catalog: 'Danh mục API',
  import: 'Nhập dữ liệu',
  http_request: 'Yêu cầu hệ thống',
};

export function formatAuditTargetTypeLabel(targetType: string | null | undefined): string {
  if (!targetType) return '—';
  return AUDIT_TARGET_TYPE_LABELS[targetType] ?? 'Đối tượng quản trị khác';
}

export function formatAuditActorLabel(event: {
  actorKind?: string | null;
  actorLabel?: string | null;
}): string {
  if (event.actorKind === 'legacy_key' || event.actorLabel === 'legacy_key') {
    return 'Khoá quản trị dùng chung (chế độ chuyển tiếp)';
  }
  if (event.actorKind === 'system') {
    return 'Hệ thống';
  }
  if (event.actorKind === 'anonymous' || !event.actorLabel) {
    return 'Chưa đăng nhập / phiên không hợp lệ';
  }
  return event.actorLabel;
}

export const AUDIT_ACTION_LABELS: Readonly<Record<string, string>> = {
  // Auth & self-service
  'auth.register': 'Đăng ký tài khoản',
  'auth.register_duplicate': 'Yêu cầu đăng ký trùng email',
  'auth.login': 'Đăng nhập',
  'auth.admin_login': 'Đăng nhập quản trị',
  'auth.login_failed': 'Đăng nhập thất bại',
  'auth.logout': 'Đăng xuất',
  'auth.refresh_reuse': 'Phát hiện dùng lại mã phiên',
  'auth.password_changed': 'Đổi mật khẩu',
  'auth.profile_updated': 'Cập nhật hồ sơ cá nhân',
  'user.profile_updated': 'Cập nhật hồ sơ cá nhân',
  'auth.session_revoked': 'Thu hồi phiên đăng nhập',
  'auth.session_expired': 'Phiên đăng nhập hết hạn',
  'auth.mfa_challenge_issued': 'Yêu cầu xác thực hai lớp',
  'auth.mfa_verified': 'Xác thực hai lớp thành công',
  'auth.mfa_verify_failed': 'Xác thực hai lớp thất bại',
  'auth.mfa_setup_started': 'Khởi tạo thiết lập xác thực hai lớp',
  'auth.mfa_enrolled': 'Kích hoạt xác thực hai lớp',
  'auth.mfa_confirm_failed': 'Xác nhận thiết lập MFA thất bại',
  'auth.mfa_recovery_codes_regenerated': 'Tạo lại mã khôi phục MFA',
  'auth.mfa_disabled': 'Tắt xác thực hai lớp',

  // IAM administration
  'iam.user.lock': 'Khoá tài khoản',
  'iam.user.unlock': 'Mở khoá tài khoản',
  'iam.user.deactivate': 'Vô hiệu hoá tài khoản',
  'iam.user.reactivate': 'Kích hoạt lại tài khoản',
  'iam.sessions.revoke_all': 'Thu hồi toàn bộ phiên của tài khoản',
  'iam.role.grant': 'Gán vai trò nghiệp vụ',
  'iam.role.revoke': 'Thu hồi vai trò nghiệp vụ',
  'iam.role.gov_jurisdiction_update': 'Cập nhật phạm vi quản lý',
  'iam.role.jurisdiction_updated': 'Cập nhật phạm vi quản lý địa bàn',
  'iam.owner_bootstrap': 'Khởi tạo chủ sở hữu hệ thống',
  'iam.mfa.reset': 'Đặt lại xác thực hai lớp (MFA)',
  'iam.operator.mfa_reset': 'Đặt lại MFA từ công cụ vận hành',
  'iam.operator.password_reset': 'Đặt lại mật khẩu từ công cụ vận hành',
  'iam.grant.create': 'Cấp hồ sơ quyền quản trị',
  'iam.grant.revoke': 'Thu hồi hồ sơ quyền quản trị',
  'iam.profile.create': 'Tạo hồ sơ quyền quản trị mới',
  'iam.profile.update': 'Cập nhật hồ sơ quyền quản trị',
  'iam.profile.archive': 'Lưu trữ hồ sơ quyền quản trị',
  'iam.profile.restore': 'Khôi phục hồ sơ quyền quản trị',

  // Tenants
  'tenant.apply': 'Đăng ký tổ chức đối tác',
  'tenant.update': 'Cập nhật thông tin tổ chức',
  'tenant.approve': 'Duyệt tổ chức đối tác',
  'tenant.reject': 'Từ chối hồ sơ tổ chức',
  'tenant.suspend': 'Đình chỉ tổ chức đối tác',
  'tenant.reactivate': 'Kích hoạt lại tổ chức đối tác',
  'tenant.member.add': 'Thêm thành viên vào tổ chức',
  'tenant.member.revoke': 'Thu hồi thành viên khỏi tổ chức',

  // Semantic actions emitted by privilegedActionAudit for 4.1 / 4.2 / 4.3 / 4.4
  'contribution.approve': 'Duyệt hồ sơ người dân gửi',
  'contribution.return': 'Trả lại hồ sơ người dân gửi',
  'contribution.reject': 'Từ chối hồ sơ người dân gửi',
  'contribution.review': 'Xét duyệt hồ sơ người dân gửi',
  'resource.submit': 'Gửi kiểm tra tài nguyên',
  'resource.return': 'Trả lại tài nguyên về hồ sơ mới',
  'resource.verify': 'Xác minh tài nguyên',
  'resource.archive': 'Lưu trữ tài nguyên',
  'resource.restore': 'Khôi phục tài nguyên',
  'resource.status': 'Chuyển trạng thái tài nguyên',
  'resource.export': 'Xuất Excel tài nguyên',
  'category.create': 'Tạo mới danh mục tài nguyên',
  'category.update': 'Cập nhật danh mục tài nguyên',
  'category.deactivate': 'Ngừng sử dụng danh mục tài nguyên',
  'category.reactivate': 'Khôi phục danh mục tài nguyên',
  'import.commit': 'Xác nhận nhập dữ liệu',
};

const GENERIC_ADMIN_ACTION_LABELS: Readonly<Record<string, string>> = {
  'admin.get.users': 'Xem danh sách người dùng',
  'admin.get.users.me': 'Xem hồ sơ cá nhân',
  'admin.get.users.me.sessions': 'Xem danh sách phiên đăng nhập',
  'admin.get.users.me.contributions': 'Xem đóng góp cá nhân',
  'admin.post.users.status': 'Cập nhật trạng thái tài khoản',
  'admin.post.users.sessions.revoke-all': 'Thu hồi toàn bộ phiên của tài khoản',
  'admin.post.users.roles': 'Gán vai trò nghiệp vụ',
  'admin.post.users.roles.revoke': 'Thu hồi vai trò nghiệp vụ',
  'admin.post.users.admin-grants': 'Cấp hồ sơ quyền quản trị',
  'admin.post.users.admin-grants.revoke': 'Thu hồi hồ sơ quyền quản trị',
  'admin.get.roles': 'Xem danh mục vai trò',
  'admin.get.admin-profiles': 'Xem hồ sơ quyền quản trị',
  'admin.post.admin-profiles': 'Tạo hồ sơ quyền quản trị mới',
  'admin.patch.admin-profiles': 'Cập nhật hồ sơ quyền quản trị',
  'admin.post.admin-profiles.archive': 'Lưu trữ hồ sơ quyền quản trị',
  'admin.post.admin-profiles.restore': 'Khôi phục hồ sơ quyền quản trị',
  'admin.get.tenants': 'Xem danh sách tổ chức',
  'admin.get.tenants.mine': 'Xem tổ chức của tôi',
  'admin.post.tenants': 'Đăng ký tổ chức đối tác',
  'admin.patch.tenants': 'Cập nhật thông tin tổ chức',
  'admin.post.tenants.decision': 'Xét duyệt tổ chức đối tác',
  'admin.get.tenants.members': 'Xem thành viên tổ chức',
  'admin.post.tenants.members': 'Thêm thành viên vào tổ chức',
  'admin.post.tenants.members.revoke': 'Thu hồi thành viên tổ chức',
  'admin.get.audit-events': 'Xem nhật ký quản trị',
  'admin.get.resource-categories': 'Xem danh mục tài nguyên',
  'admin.get.resource-categories.impact': 'Xem ảnh hưởng danh mục tài nguyên',
  'admin.get.resource-categories.events': 'Xem lịch sử danh mục tài nguyên',
  'admin.get.resources': 'Xem danh sách tài nguyên',
  'admin.post.resources': 'Thêm tài nguyên',
  'admin.post.resources.register': 'Đăng ký tài nguyên từ dữ liệu có sẵn',
  'admin.patch.resources': 'Cập nhật thông tin tài nguyên',
  'admin.put.resources.categories': 'Cập nhật danh mục tài nguyên',
  'admin.put.resources.cover': 'Đặt ảnh đại diện tài nguyên',
  'admin.post.resources.surveys': 'Liên kết hồ sơ khảo sát với tài nguyên',
  'admin.delete.resources.surveys': 'Gỡ liên kết hồ sơ khảo sát khỏi tài nguyên',
  'admin.post.resources.media': 'Tải lên ảnh / minh chứng tài nguyên',
  'admin.delete.resources.media': 'Xoá ảnh / minh chứng tài nguyên',
  'admin.get.resources.media.file': 'Xem ảnh / minh chứng tài nguyên',
  'admin.get.resources.unregistered': 'Xem dữ liệu chưa đăng ký tài nguyên',
  'admin.get.resources.duplicates': 'Kiểm tra trùng lặp tài nguyên',
  'admin.get.resources.events': 'Xem lịch sử tài nguyên',
  'admin.get.surveys': 'Xem hồ sơ người dân gửi',
  'admin.get.surveys.forms': 'Xem biểu mẫu khảo sát',
  'admin.get.surveys.link-options': 'Xem danh sách liên kết hồ sơ khảo sát',
  'admin.get.surveys.media.file': 'Xem minh chứng hồ sơ người dân gửi',
  'admin.put.surveys': 'Chỉnh sửa hồ sơ người dân gửi',
  'admin.put.surveys.categories': 'Cập nhật danh mục hồ sơ người dân gửi',
  'admin.post.surveys.media': 'Tải lên minh chứng hồ sơ người dân gửi',
  'admin.delete.surveys.media': 'Gỡ minh chứng hồ sơ người dân gửi',
  'admin.get.resource-imports': 'Xem lô nhập tài nguyên',
  'admin.post.resource-imports': 'Kiểm tra tệp nhập tài nguyên',
  'admin.post.resource-imports.cancel': 'Huỷ lô nhập tài nguyên',
  'admin.get.resource-templates': 'Xem mẫu Excel nhập tài nguyên',
  'admin.post.import.parse': 'Kiểm tra tệp Excel nhập làng',
  'admin.post.import.kml.parse': 'Kiểm tra tệp KML/KMZ',
  'admin.patch.villages': 'Cập nhật thông tin làng nghề',
  'admin.post.villages.cover-image': 'Tải ảnh bìa làng nghề',
  'admin.delete.villages.cover-image': 'Gỡ ảnh bìa làng nghề',
  'admin.get.villages.sites': 'Xem điểm tham quan của làng',
  'admin.patch.sites': 'Cập nhật điểm tham quan',
  'admin.post.sites.boundary.preview': 'Xem trước ranh giới điểm tham quan',
  'admin.delete.sites.boundary': 'Xoá ranh giới điểm tham quan',
  'admin.post.sites.cover-image': 'Tải ảnh bìa điểm tham quan',
  'admin.delete.sites.cover-image': 'Gỡ ảnh bìa điểm tham quan',
  'admin.post.sites.panorama-image': 'Tải ảnh 360° điểm tham quan',
  'admin.delete.sites.panorama-image': 'Gỡ ảnh 360° điểm tham quan',
  'admin.get.villages.heritage-buildings': 'Xem công trình di sản của làng',
  'admin.patch.heritage-buildings': 'Cập nhật công trình di sản',
  'admin.post.heritage-buildings.photos': 'Tải ảnh công trình di sản',
  'admin.patch.media': 'Cập nhật thông tin ảnh',
  'admin.delete.media': 'Xoá ảnh',
  'admin.get.generic-entities': 'Xem danh sách dữ liệu khác',
  'admin.get.generic': 'Xem dữ liệu khác',
  'admin.patch.generic': 'Cập nhật dữ liệu khác',
  'admin.get.api-catalog': 'Xem danh mục API',
  'admin.get.api-catalog.json': 'Xem danh mục API',
  'admin.get.api-catalog.xlsx': 'Tải danh mục API (Excel)',
  'admin.get.openapi.json': 'Tải đặc tả OpenAPI',
};

function deriveGenericVietnameseAction(
  action: string,
  context?: { httpMethod?: string | null; route?: string | null },
): string | null {
  const method = (
    context?.httpMethod ??
    (/^admin\.(get|post|put|patch|delete)\./i.exec(action)?.[1] ?? '')
  ).toUpperCase();
  const routeOrSlug = (context?.route ?? action).toLowerCase();

  const verbMap: Readonly<Record<string, string>> = {
    GET: 'Xem',
    POST: 'Thêm / thực hiện',
    PUT: 'Cập nhật',
    PATCH: 'Cập nhật',
    DELETE: 'Xoá',
  };
  const verb = verbMap[method];
  if (!verb) return null;

  if (routeOrSlug.includes('resource-categories')) return `${verb} danh mục tài nguyên`;
  if (routeOrSlug.includes('resource-templates')) return 'Tải mẫu Excel nhập tài nguyên';
  if (routeOrSlug.includes('resource-imports')) return `${verb} lô nhập tài nguyên`;
  if (routeOrSlug.includes('resource-exports')) return 'Xuất Excel tài nguyên';
  if (routeOrSlug.includes('resources')) return `${verb} tài nguyên du lịch`;
  if (routeOrSlug.includes('surveys')) return `${verb} hồ sơ người dân gửi`;
  if (routeOrSlug.includes('heritage-buildings')) return `${verb} công trình di sản`;
  if (routeOrSlug.includes('sites')) return `${verb} điểm tham quan`;
  if (routeOrSlug.includes('villages')) return `${verb} thông tin làng nghề`;
  if (routeOrSlug.includes('media')) return `${verb} ảnh và minh chứng`;
  if (routeOrSlug.includes('tenants')) return `${verb} tổ chức đối tác`;
  if (routeOrSlug.includes('admin-profiles')) return `${verb} hồ sơ quyền quản trị`;
  if (routeOrSlug.includes('audit-events')) return 'Xem nhật ký quản trị';
  if (routeOrSlug.includes('users')) return `${verb} tài khoản người dùng`;
  if (routeOrSlug.includes('roles')) return `${verb} vai trò`;
  if (routeOrSlug.includes('api-catalog') || routeOrSlug.includes('openapi')) {
    return 'Xem danh mục API';
  }
  return null;
}

export function formatAuditActionLabel(
  action: string,
  context?: { httpMethod?: string | null; route?: string | null },
): string {
  if (AUDIT_ACTION_LABELS[action]) {
    return AUDIT_ACTION_LABELS[action];
  }
  if (GENERIC_ADMIN_ACTION_LABELS[action]) {
    return GENERIC_ADMIN_ACTION_LABELS[action];
  }
  const derived = deriveGenericVietnameseAction(action, context);
  if (derived) {
    return derived;
  }
  return 'Thao tác quản trị khác';
}

export const CONTRIBUTION_FORM_LABELS: Readonly<Record<string, string>> = {
  kien_truc: 'Di sản kiến trúc',
  my_thuat: 'Mỹ thuật & hiện vật',
  phi_vat_the: 'Di sản phi vật thể',
  canh_quan: 'Tổ hợp cảnh quan',
  san_pham: 'Sản phẩm làng nghề',
};

export const CONTRIBUTION_STATUS_LABELS: Readonly<Record<string, string>> = {
  draft: 'Đang soạn',
  submitted: 'Chờ duyệt',
  returned: 'Cần bổ sung',
  approved: 'Đã duyệt',
  rejected: 'Từ chối',
};

const IAM_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  invalid_credentials: 'Email hoặc mật khẩu không đúng, hoặc tài khoản đang bị tạm khoá.',
  account_locked: 'Tài khoản này đang bị khoá hoặc vô hiệu hoá. Vui lòng liên hệ quản trị viên.',
  registration_closed: 'Chức năng tự đăng ký tài khoản hiện đang tạm đóng.',
  email_already_exists: 'Địa chỉ email này đã được đăng ký. Vui lòng đăng nhập hoặc dùng email khác.',
  weak_password: 'Mật khẩu chưa đạt yêu cầu (tối thiểu 10 ký tự, không trùng email và không quá phổ biến).',
  wrong_current_password: 'Mật khẩu hiện tại không chính xác.',
  same_password: 'Mật khẩu mới phải khác mật khẩu hiện tại.',
  invalid_token: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại.',
  forbidden: 'Bạn không có quyền thực hiện thao tác này.',
  out_of_scope: 'Thao tác nằm ngoài phạm vi làng hoặc tổ chức được cấp quyền.',
  last_owner: 'Không thể khoá, vô hiệu hoá hoặc thu hồi Chủ sở hữu hệ thống đang hoạt động cuối cùng.',
  admin_target_requires_owner:
    'Chỉ Chủ sở hữu hệ thống mới được thay đổi trạng thái, vai trò hoặc phiên của tài khoản quản trị.',
  cannot_self_grant: 'Không thể tự cấp quyền quản trị cho chính tài khoản của bạn.',
  cannot_self_lock: 'Không thể tự khoá hoặc tự vô hiệu hoá tài khoản đang sử dụng.',
  owner_requires_global_scope: 'Hồ sơ Chủ sở hữu hệ thống bắt buộc có phạm vi toàn hệ thống.',
  target_not_active: 'Chỉ có thể thực hiện thao tác này trên tài khoản đang hoạt động.',
  system_profile: 'Hồ sơ quyền mặc định của hệ thống không thể chỉnh sửa hoặc lưu trữ.',
  profile_in_use: 'Không thể lưu trữ hồ sơ này vì vẫn còn tài khoản đang được cấp quyền sử dụng.',
  dangerous_permission:
    'Hồ sơ tuỳ biến không được chứa quyền đặc quyền (chỉ dành cho Chủ sở hữu hệ thống).',
  exceeds_admin_ceiling: 'Danh sách quyền vượt quá phạm vi tối đa được phép của hệ thống.',
  max_pending_tenants: 'Mỗi tài khoản chỉ được có tối đa 3 hồ sơ đăng ký tổ chức đang chờ duyệt.',
  cannot_assign_owner: 'Không thể gán vai trò Chủ đơn vị qua thao tác thêm thành viên.',
  last_tenant_owner: 'Không thể gỡ Chủ đơn vị cuối cùng của tổ chức.',
  tenant_suspended: 'Tổ chức này đang bị đình chỉ hoạt động.',
  tenant_not_active: 'Tổ chức hiện chưa ở trạng thái hoạt động.',
  revision_conflict: 'Dữ liệu đã được cập nhật ở nơi khác. Vui lòng tải lại trang rồi thử lại.',
  reason_required: 'Vui lòng nhập lý do trước khi xác nhận thao tác.',
  note_required: 'Vui lòng nhập ghi chú lý do trước khi xác nhận.',
  rate_limited: 'Bạn thao tác quá nhiều lần trong thời gian ngắn. Vui lòng thử lại sau ít phút.',
  auth_not_configured: 'Dịch vụ xác thực chưa được cấu hình đầy đủ trên máy chủ.',
  invalid_mfa_code: 'Mã xác thực không đúng hoặc đã hết hạn.',
  mfa_enrollment_required:
    'Tài khoản quản trị phải bật xác thực hai lớp trước khi sử dụng chức năng quản trị.',
  mfa_reauth_required: 'Vui lòng đăng nhập lại kèm xác thực hai lớp để sử dụng quyền quản trị mới.',
  mfa_required_for_admin:
    'Tài khoản quản trị bắt buộc duy trì xác thực hai lớp và không thể tự tắt.',
  mfa_not_configured: 'Dịch vụ xác thực hai lớp chưa được cấu hình trên máy chủ.',
  mfa_already_enabled: 'Tài khoản này đã kích hoạt xác thực hai lớp.',
  mfa_not_pending: 'Vui lòng khởi tạo thiết lập xác thực hai lớp trước khi xác nhận mã.',
  mfa_not_enabled: 'Tài khoản chưa kích hoạt xác thực hai lớp.',
  cannot_self_reset_mfa: 'Không thể tự đặt lại xác thực hai lớp của chính tài khoản đang đăng nhập.',
  session_expired:
    'Phiên quản trị đã hết hạn do không hoạt động hoặc quá thời gian cho phép. Vui lòng đăng nhập lại.',
  session_revoked: 'Phiên đăng nhập đã bị thu hồi. Vui lòng đăng nhập lại.',
  no_jurisdiction:
    'Bạn chưa được phân công phạm vi quản lý. Bạn chỉ xem được dữ liệu công khai.',
};

export function formatIamErrorMessage(error: unknown): string {
  if (error instanceof IamApiError) {
    if (error.code === 'dangerous_permission' && Array.isArray(error.details?.dangerousPermissions)) {
      const list = (error.details.dangerousPermissions as string[])
        .map((c) => formatPermissionLabel(c))
        .join(', ');
      return `Cấu hình nguy hiểm: hồ sơ tuỳ biến không được phép chứa các quyền đặc quyền (${list}).`;
    }
    if (IAM_ERROR_MESSAGES[error.code]) {
      return IAM_ERROR_MESSAGES[error.code];
    }
    if (error.message && !/^[a-z0-9_]+$/.test(error.message.trim())) {
      return error.message;
    }
    return 'Không thể thực hiện thao tác. Vui lòng thử lại.';
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return 'Đã xảy ra lỗi không xác định. Vui lòng thử lại.';
}

const VN_DATE_TIME = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

export function formatVnDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  return Number.isNaN(dt.getTime()) ? iso : VN_DATE_TIME.format(dt);
}
