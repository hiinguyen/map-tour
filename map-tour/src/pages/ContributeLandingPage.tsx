import { Link, useParams } from 'react-router-dom';
import { useVillage } from '../context/VillageContext';
import { CONTRIBUTE_GROUPS, formatVillageNaturalName } from '../lib/contributeGroups';
import { villageContributeNewPath } from '../routes';

export function ContributeLandingPage() {
  const { villageSlug = '' } = useParams<{ villageSlug: string }>();
  const { village } = useVillage();

  const naturalVillage = formatVillageNaturalName(village?.name);

  return (
    <div className="contrib-page">
      <div className="contrib-shell">
        <header className="contrib-hero">
          <div className="contrib-hero__seal-row">
            <span className="motif-seal contrib-hero__seal" aria-hidden="true">
              Sổ
            </span>
            <span className="contrib-hero__context">Sổ tư liệu cộng đồng · {village?.name ?? 'Làng truyền thống'}</span>
          </div>
          <h1 className="contrib-hero__title">Kể cho chúng tôi về {naturalVillage}</h1>
          <p className="contrib-hero__lead">
            Bạn biết một ngôi đình, một nghề, một lễ hội hay một món quà quê? Ghi lại để Ban quản lý lưu giữ.
          </p>

          <ol className="contrib-sequence" aria-label="Quy trình đóng góp thông tin">
            <li className="contrib-sequence__item">
              <span className="contrib-sequence__num" aria-hidden="true">
                1
              </span>
              <div>
                <strong>Chia sẻ điều bạn biết</strong>
                <span>Chọn một chủ đề gần gũi: ngôi đình, nghề, lễ hội, cảnh quan hay sản vật quê.</span>
              </div>
            </li>
            <li className="contrib-sequence__item">
              <span className="contrib-sequence__num" aria-hidden="true">
                2
              </span>
              <div>
                <strong>Điền thông tin và gửi</strong>
                <span>Kể bằng lời của bạn, thêm ảnh hoặc tài liệu nếu có. Không cần tài khoản.</span>
              </div>
            </li>
            <li className="contrib-sequence__item">
              <span className="contrib-sequence__num" aria-hidden="true">
                3
              </span>
              <div>
                <strong>Ban quản lý xem xét</strong>
                <span>Ban quản lý đọc, kiểm tra và xếp vào danh mục phù hợp trước khi sử dụng.</span>
              </div>
            </li>
          </ol>

          <p className="contrib-hero__privacy">
            Mọi hồ sơ gửi lên đều được Ban quản lý xem xét trước khi sử dụng và không tự động công bố. Tên và thông
            tin liên hệ cá nhân của bạn không bao giờ hiển thị công khai.
          </p>
        </header>

        <section className="contrib-chooser" aria-labelledby="contrib-chooser-heading">
          <div className="contrib-chooser__head">
            <h2 id="contrib-chooser-heading" className="contrib-chooser__title">
              Chọn chủ đề bạn muốn kể
            </h2>
            <div className="motif-rule-start" aria-hidden="true" />
          </div>

          <div className="contrib-panels" role="list">
            {CONTRIBUTE_GROUPS.map((group) => (
              <Link
                key={group.key}
                role="listitem"
                to={villageContributeNewPath(villageSlug, group.key)}
                className="contrib-panel"
                data-group-key={group.key}
              >
                <span className="contrib-panel__frame" aria-hidden="true" />
                <div className="contrib-panel__top">
                  <span className="contrib-panel__seal" aria-hidden="true">
                    {group.seal}
                  </span>
                </div>
                <div className="contrib-panel__body">
                  <h3 className="contrib-panel__name">{group.name}</h3>
                  <span className="contrib-panel__rule" aria-hidden="true" />
                  <p className="contrib-panel__desc">{group.description}</p>
                </div>
                <div className="contrib-panel__foot">
                  <span className="contrib-panel__effort">{group.effort}</span>
                </div>
              </Link>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
