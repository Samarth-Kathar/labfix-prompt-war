import React from 'react';
import { useApp } from '../context/AppContext';
import { LINEAR_NAV_ITEMS, LINEAR_STAGES } from '../navigation/linearViews';

interface SidebarProps {
  mobileOpen: boolean;
  setMobileOpen: (open: boolean) => void;
}

export const Sidebar: React.FC<SidebarProps> = ({ mobileOpen, setMobileOpen }) => {
  const { currentUser, currentView, setCurrentView } = useApp();

  const handleNav = (view: string) => {
    setCurrentView(view);
    setMobileOpen(false);
  };

  if (!currentUser) return null;

  return (
    <aside className={`sidebar ${mobileOpen ? 'mobile-open' : ''}`}>
      <div className="sidebar-header">
        <div
          className="brand-logo"
          onClick={() => handleNav('overview')}
        >
          <div className="brand-icon">
            <i className="fa-solid fa-microchip"></i>
          </div>
          <div>
            <span>LabFix</span>
            <div
              style={{
                fontSize: '0.65rem',
                color: '#38bdf8',
                fontWeight: 600,
                letterSpacing: '0.05em',
                textTransform: 'uppercase',
              }}
            >
              NMIET Pune
            </div>
          </div>
        </div>
        <div className="d-flex align-items-center gap-2">
          <span className="role-badge-pill">ALL ACCESS</span>
          <button
            className="icon-btn d-mobile-close"
            onClick={() => setMobileOpen(false)}
            title="Close Menu"
            style={{
              width: '32px',
              height: '32px',
              border: 'none',
              background: 'rgba(255, 255, 255, 0.1)',
              color: '#ffffff',
              borderRadius: 'var(--radius-sm)',
              cursor: 'pointer',
            }}
          >
            <i className="fa-solid fa-xmark"></i>
          </button>
        </div>
      </div>

      <div className="sidebar-nav">
        {LINEAR_STAGES.map((stage) => {
          const items = LINEAR_NAV_ITEMS.filter((item) => item.stageId === stage.id);
          return (
            <React.Fragment key={stage.id}>
              <div className="nav-section-title">
                0{stage.stepNumber} · {stage.title}
              </div>
              {items.map((item) => {
                const isInventorySubView =
                  item.view === 'inventory-list' &&
                  (currentView === 'inventory-detail' || currentView === 'inventory-replace');
                const isActive = currentView === item.view || isInventorySubView;

                return (
                  <button
                    key={item.view}
                    className={`nav-link ${isActive ? 'active' : ''}`}
                    onClick={() => handleNav(item.view)}
                  >
                    <i className={item.icon}></i>
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </React.Fragment>
          );
        })}
      </div>

      <div className="sidebar-footer">
        <div className="user-profile-mini">
          <div className="user-avatar">{currentUser.full_name.charAt(0)}</div>
          <div className="user-info-text">
            <div className="user-name">{currentUser.full_name}</div>
            <div className="user-role-label">
              {currentUser.role.toUpperCase()} • {currentUser.department}
            </div>
          </div>
        </div>
      </div>
    </aside>
  );
};
