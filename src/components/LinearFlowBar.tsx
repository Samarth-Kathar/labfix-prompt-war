import React from 'react';
import { useApp } from '../context/AppContext';
import { LINEAR_NAV_ITEMS, LINEAR_STAGES, getStageForView } from '../navigation/linearViews';

export const LinearFlowBar: React.FC = () => {
  const { currentView, setCurrentView } = useApp();

  const effectiveView =
    currentView === 'inventory-detail' || currentView === 'inventory-replace'
      ? 'inventory-list'
      : currentView;

  const currentIdx = Math.max(
    0,
    LINEAR_NAV_ITEMS.findIndex((item) => item.view === effectiveView)
  );
  const currentStageId = getStageForView(currentView);
  const hasPrev = currentIdx > 0;
  const hasNext = currentIdx < LINEAR_NAV_ITEMS.length - 1;

  const handlePrev = () => {
    if (hasPrev) {
      setCurrentView(LINEAR_NAV_ITEMS[currentIdx - 1].view);
    }
  };

  const handleNext = () => {
    if (hasNext) {
      setCurrentView(LINEAR_NAV_ITEMS[currentIdx + 1].view);
    }
  };

  return (
    <div className="linear-flow-bar">
      <div className="linear-stages-track">
        {LINEAR_STAGES.map((stage, idx) => {
          const isActive = stage.id === currentStageId;
          return (
            <React.Fragment key={stage.id}>
              <button
                type="button"
                className={`linear-stage-btn ${isActive ? 'active' : ''}`}
                onClick={() => setCurrentView(stage.defaultView)}
                title={`Jump to ${stage.title}`}
              >
                <i className={stage.icon}></i>
                <span>{stage.shortTitle}</span>
              </button>
              {idx < LINEAR_STAGES.length - 1 && (
                <i className="fa-solid fa-chevron-right linear-stage-sep" aria-hidden="true"></i>
              )}
            </React.Fragment>
          );
        })}
      </div>

      <div className="linear-step-controls">
        <span className="linear-step-counter">
          {currentIdx + 1} / {LINEAR_NAV_ITEMS.length}
        </span>
        <button
          type="button"
          className="btn btn-outline btn-sm"
          onClick={handlePrev}
          disabled={!hasPrev}
          title={hasPrev ? `Previous: ${LINEAR_NAV_ITEMS[currentIdx - 1].label}` : 'First Dashboard'}
        >
          <i className="fa-solid fa-arrow-left"></i>
          <span>Prev</span>
        </button>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={handleNext}
          disabled={!hasNext}
          title={hasNext ? `Next: ${LINEAR_NAV_ITEMS[currentIdx + 1].label}` : 'Last Dashboard'}
        >
          <span>Next</span>
          <i className="fa-solid fa-arrow-right"></i>
        </button>
      </div>
    </div>
  );
};
