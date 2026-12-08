export interface LinearNavItem {
  view: string;
  label: string;
  icon: string;
  stageId: 'hod' | 'faculty' | 'technician' | 'inventory';
}

export interface LinearStage {
  id: 'hod' | 'faculty' | 'technician' | 'inventory';
  stepNumber: number;
  title: string;
  shortTitle: string;
  defaultView: string;
  icon: string;
}

export const LINEAR_STAGES: LinearStage[] = [
  {
    id: 'hod',
    stepNumber: 1,
    title: 'HOD Control Center',
    shortTitle: '1. HOD Control',
    defaultView: 'overview',
    icon: 'fa-solid fa-crown',
  },
  {
    id: 'faculty',
    stepNumber: 2,
    title: 'Faculty Portal',
    shortTitle: '2. Faculty Portal',
    defaultView: 'faculty-dashboard',
    icon: 'fa-solid fa-chalkboard-user',
  },
  {
    id: 'technician',
    stepNumber: 3,
    title: 'Technician Workspace',
    shortTitle: '3. Technician Ops',
    defaultView: 'tech-dashboard',
    icon: 'fa-solid fa-screwdriver-wrench',
  },
  {
    id: 'inventory',
    stepNumber: 4,
    title: 'Hardware Asset Ops',
    shortTitle: '4. Inventory & Logs',
    defaultView: 'inventory-list',
    icon: 'fa-solid fa-boxes-stacked',
  },
];

export const LINEAR_NAV_ITEMS: LinearNavItem[] = [
  // Stage 1: HOD Control Center
  { view: 'overview', label: 'Overview', icon: 'fa-solid fa-chart-pie', stageId: 'hod' },
  { view: 'hod-infrastructure', label: 'Infrastructure', icon: 'fa-solid fa-network-wired', stageId: 'hod' },
  { view: 'hod-complaints', label: 'All Complaints', icon: 'fa-solid fa-ticket-simple', stageId: 'hod' },
  { view: 'hod-health', label: 'Computer Health', icon: 'fa-solid fa-heart-pulse', stageId: 'hod' },
  { view: 'hod-technicians', label: 'Technicians', icon: 'fa-solid fa-user-gear', stageId: 'hod' },
  { view: 'hod-reports', label: 'Reports & Analytics', icon: 'fa-solid fa-chart-line', stageId: 'hod' },

  // Stage 2: Faculty Portal
  { view: 'faculty-dashboard', label: 'Faculty Dashboard', icon: 'fa-solid fa-house', stageId: 'faculty' },
  { view: 'faculty-report', label: 'Report Fault', icon: 'fa-solid fa-triangle-exclamation', stageId: 'faculty' },
  { view: 'faculty-complaints', label: 'Faculty Complaints', icon: 'fa-solid fa-list-check', stageId: 'faculty' },

  // Stage 3: Technician Workspace
  { view: 'tech-dashboard', label: 'Complaint Queue', icon: 'fa-solid fa-screwdriver-wrench', stageId: 'technician' },
  { view: 'tech-sms', label: 'SMS Alerts & Phone', icon: 'fa-solid fa-comment-sms', stageId: 'technician' },
  { view: 'tech-history', label: 'Repair History', icon: 'fa-solid fa-clock-rotate-left', stageId: 'technician' },

  // Stage 4: Hardware Asset Ops & Logs
  { view: 'inventory-list', label: 'Computer Inventory', icon: 'fa-solid fa-boxes-stacked', stageId: 'inventory' },
  { view: 'inventory-add', label: 'Add Computer', icon: 'fa-solid fa-plus-circle', stageId: 'inventory' },
  { view: 'hod-audit-logs', label: 'Audit Logs', icon: 'fa-solid fa-clipboard-list', stageId: 'inventory' },
  { view: 'hod-sms-logs', label: 'SMS Dispatch Logs', icon: 'fa-solid fa-tower-broadcast', stageId: 'inventory' },
];

export function getStageForView(view: string): LinearStage['id'] {
  if (view === 'inventory-detail' || view === 'inventory-replace') {
    return 'inventory';
  }
  const found = LINEAR_NAV_ITEMS.find((item) => item.view === view);
  return found ? found.stageId : 'hod';
}
