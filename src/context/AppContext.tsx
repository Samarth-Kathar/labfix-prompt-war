import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import {
  User,
  Wing,
  Floor,
  Laboratory,
  Computer,
  Complaint,
  MaintenanceRecord,
  Notification,
  AuditLog,
  SMSLog,
  ComputerReplacement,
  ComputerStatus,
  ComplaintPriority,
} from '../types';

export interface ToastItem {
  id: string;
  title: string;
  message: string;
  type: 'success' | 'danger' | 'warning' | 'info';
}

interface BootstrapPayload {
  users: User[];
  wings: Wing[];
  floors: Floor[];
  laboratories: Laboratory[];
  computers: Computer[];
  complaints: Complaint[];
  maintenanceRecords: MaintenanceRecord[];
  notifications: Notification[];
  auditLogs: AuditLog[];
  smsLogs: SMSLog[];
  replacements: ComputerReplacement[];
}

interface AppContextType {
  currentUser: User | null;
  users: User[];
  wings: Wing[];
  floors: Floor[];
  laboratories: Laboratory[];
  computers: Computer[];
  complaints: Complaint[];
  maintenanceRecords: MaintenanceRecord[];
  notifications: Notification[];
  auditLogs: AuditLog[];
  smsLogs: SMSLog[];
  replacements: ComputerReplacement[];
  theme: 'light' | 'dark';
  toasts: ToastItem[];
  currentView: string;
  selectedComplaintCode: string | null;
  selectedComputerId: number | null;
  isLoadingData: boolean;
  initError: string | null;
  // Actions
  setCurrentView: (view: string) => void;
  setSelectedComplaintCode: (code: string | null) => void;
  setSelectedComputerId: (id: number | null) => void;
  switchUser: (userId: number) => Promise<void>;
  refreshData: () => Promise<void>;
  retryInit: () => Promise<void>;
  toggleTheme: () => void;
  showToast: (title: string, message: string, type?: 'success' | 'danger' | 'warning' | 'info') => void;
  removeToast: (id: string) => void;
  markNotificationRead: (id: number) => Promise<void>;
  markAllNotificationsRead: () => Promise<void>;
  createComplaint: (data: {
    computer_id: number;
    problem_category: string;
    priority: ComplaintPriority;
    description: string;
    attachment_filename?: string;
  }) => Promise<Complaint>;
  acceptComplaint: (complaintId: number) => Promise<{ success: boolean; message: string }>;
  startRepair: (complaintId: number) => Promise<{ success: boolean; message: string }>;
  resolveComplaint: (
    complaintId: number,
    data: {
      diagnosis: string;
      action_taken: string;
      parts_replaced: string;
      solution_description: string;
      repair_notes: string;
      computer_operational_status: ComputerStatus;
    }
  ) => Promise<{ success: boolean; message: string }>;
  updateTechnicianPhone: (newPhone: string) => Promise<boolean>;
  addComputer: (data: Omit<Computer, 'id' | 'is_active' | 'operational_status'>) => Promise<Computer>;
  decommissionComputer: (computerId: number, reason: string) => Promise<void>;
  replaceComputer: (
    oldComputerId: number,
    newData: {
      computer_id_code: string;
      brand: string;
      model: string;
      serial_number: string;
      processor: string;
      ram: string;
      storage: string;
      os: string;
      reason: string;
      notes?: string;
    }
  ) => Promise<Computer>;
  resetToDemoDefaults: () => Promise<void>;
}

const AppContext = createContext<AppContextType | undefined>(undefined);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const saved = localStorage.getItem('labfix_theme');
    return saved === 'dark' ? 'dark' : 'light';
  });

  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [currentView, setCurrentView] = useState<string>('overview');
  const [selectedComplaintCode, setSelectedComplaintCode] = useState<string | null>(null);
  const [selectedComputerId, setSelectedComputerId] = useState<number | null>(null);
  const [isLoadingData, setIsLoadingData] = useState<boolean>(true);
  const [initError, setInitError] = useState<string | null>(null);

  // Token and current user are stored strictly in React memory (auto-provisioned for direct competition access)
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<User | null>(null);

  // SQLite-backed datasets
  const [users, setUsers] = useState<User[]>([]);
  const [wings, setWings] = useState<Wing[]>([]);
  const [floors, setFloors] = useState<Floor[]>([]);
  const [laboratories, setLaboratories] = useState<Laboratory[]>([]);
  const [computers, setComputers] = useState<Computer[]>([]);
  const [complaints, setComplaints] = useState<Complaint[]>([]);
  const [maintenanceRecords, setMaintenanceRecords] = useState<MaintenanceRecord[]>([]);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [smsLogs, setSmsLogs] = useState<SMSLog[]>([]);
  const [replacements, setReplacements] = useState<ComputerReplacement[]>([]);

  const currentUserRef = useRef<User | null>(null);
  const authTokenRef = useRef<string | null>(null);
  const hasInitializedRef = useRef<boolean>(false);
  const bootstrapInFlightRef = useRef<Promise<void> | null>(null);

  useEffect(() => {
    currentUserRef.current = currentUser;
  }, [currentUser]);

  useEffect(() => {
    authTokenRef.current = authToken;
  }, [authToken]);

  // Sync theme attribute
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('labfix_theme', theme);
  }, [theme]);

  const toggleTheme = () => {
    setTheme((prev) => (prev === 'light' ? 'dark' : 'light'));
  };

  const removeToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const showToast = useCallback(
    (
      title: string,
      message: string,
      type: 'success' | 'danger' | 'warning' | 'info' = 'info'
    ) => {
      const id = `${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
      setToasts((prev) => [...prev, { id, title, message, type }]);
      setTimeout(() => {
        removeToast(id);
      }, 5000);
    },
    [removeToast]
  );

  const apiFetch = useCallback(
    async <T,>(url: string, options: RequestInit = {}, tokenOverride?: string): Promise<T> => {
      const token = tokenOverride ?? authTokenRef.current;
      const headers: Record<string, string> = {
        ...(options.headers as Record<string, string> | undefined),
      };
      if (options.body && !headers['Content-Type']) {
        headers['Content-Type'] = 'application/json';
      }
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }

      const response = await fetch(url, { ...options, headers });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error((data as { error?: string }).error || `Request failed (${response.status})`);
      }
      return data as T;
    },
    []
  );

  const applyBootstrap = useCallback((data: BootstrapPayload) => {
    setUsers(data.users || []);
    setWings(data.wings || []);
    setFloors(data.floors || []);
    setLaboratories(data.laboratories || []);
    setComputers(data.computers || []);
    setComplaints(data.complaints || []);
    setMaintenanceRecords(data.maintenanceRecords || []);
    setNotifications(data.notifications || []);
    setAuditLogs(data.auditLogs || []);
    setSmsLogs(data.smsLogs || []);
    setReplacements(data.replacements || []);
  }, []);

  const fetchBootstrap = useCallback(
    async (tokenOverride?: string) => {
      const token = tokenOverride ?? authTokenRef.current;
      if (!token) return;
      if (bootstrapInFlightRef.current && !tokenOverride) {
        return bootstrapInFlightRef.current;
      }

      const promise = (async () => {
        setIsLoadingData(true);
        try {
          const data = await apiFetch<BootstrapPayload>('/api/bootstrap', {}, token);
          applyBootstrap(data);
        } catch (err) {
          console.error('Failed to sync SQLite data:', err);
        } finally {
          setIsLoadingData(false);
          bootstrapInFlightRef.current = null;
        }
      })();

      bootstrapInFlightRef.current = promise;
      return promise;
    },
    [apiFetch, applyBootstrap]
  );

  const refreshData = useCallback(async () => {
    await fetchBootstrap();
  }, [fetchBootstrap]);

  const initSession = useCallback(async () => {
    setInitError(null);
    setIsLoadingData(true);
    try {
      const res = await apiFetch<{ token: string; user: User }>('/api/auth/demo-login', {
        method: 'POST',
        body: JSON.stringify({ username: 'hod' }),
      });
      authTokenRef.current = res.token;
      setAuthToken(res.token);
      setCurrentUser(res.user);
      await fetchBootstrap(res.token);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to connect to LabFix server.';
      setInitError(msg);
      setIsLoadingData(false);
    }
  }, [apiFetch, fetchBootstrap]);

  useEffect(() => {
    if (hasInitializedRef.current) return;
    hasInitializedRef.current = true;
    void initSession();
  }, [initSession]);

  // Connect real-time SSE notification stream + periodic fallback polling when authenticated
  useEffect(() => {
    if (!authToken || !currentUser) return;

    const eventSource = new EventSource(`/api/events?token=${encodeURIComponent(authToken)}`);

    eventSource.addEventListener('complaint_created', (event) => {
      try {
        const payload = JSON.parse((event as MessageEvent).data) as {
          complaint?: Complaint;
          title?: string;
          message?: string;
        };
        void fetchBootstrap();
        const activeUser = currentUserRef.current;
        if (activeUser && (activeUser.role === 'technician' || activeUser.role === 'hod')) {
          showToast(
            payload.title || 'New Fault Reported',
            payload.message || 'A new workstation fault requires attention.',
            payload.complaint?.priority === 'Critical' || payload.complaint?.priority === 'High'
              ? 'danger'
              : 'warning'
          );
        }
      } catch {
        void fetchBootstrap();
      }
    });

    eventSource.addEventListener('complaint_updated', (event) => {
      try {
        const payload = JSON.parse((event as MessageEvent).data) as {
          complaint?: Complaint;
          action?: string;
          message?: string;
        };
        void fetchBootstrap();
        const activeUser = currentUserRef.current;
        if (
          activeUser &&
          payload.complaint &&
          (activeUser.role === 'hod' ||
            (activeUser.role === 'faculty' && payload.complaint.faculty_id === activeUser.id))
        ) {
          showToast(
            `Ticket ${payload.complaint.complaint_code}: ${payload.action || payload.complaint.status}`,
            payload.message || `Status updated to ${payload.complaint.status}.`,
            payload.complaint.status === 'Resolved' ? 'success' : 'info'
          );
        }
      } catch {
        void fetchBootstrap();
      }
    });

    eventSource.addEventListener('inventory_updated', () => {
      void fetchBootstrap();
    });

    eventSource.addEventListener('data_updated', () => {
      void fetchBootstrap();
    });

    eventSource.addEventListener('system_reset', () => {
      void fetchBootstrap();
      showToast('Database Reset', 'System restored to pristine baseline state.', 'info');
    });

    const intervalId = window.setInterval(() => {
      void fetchBootstrap();
    }, 10000);

    return () => {
      eventSource.close();
      window.clearInterval(intervalId);
    };
  }, [authToken, currentUser?.id, fetchBootstrap, showToast]);

  const switchUser = async (userId: number) => {
    try {
      const res = await apiFetch<{ token: string; user: User }>('/api/auth/demo-login', {
        method: 'POST',
        body: JSON.stringify({ userId }),
      });
      authTokenRef.current = res.token;
      setAuthToken(res.token);
      setCurrentUser(res.user);
      setSelectedComplaintCode(null);
      await fetchBootstrap(res.token);
      showToast(
        'Active Persona Updated',
        `Operating as ${res.user.full_name} [${res.user.role.toUpperCase()}]`,
        'info'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to switch user.';
      showToast('Switch Failed', msg, 'danger');
    }
  };

  const markNotificationRead = async (id: number) => {
    setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, is_read: 1 } : n)));
    try {
      await apiFetch(`/api/notifications/${id}/read`, { method: 'POST' });
    } catch (err) {
      console.error('Failed to mark notification read:', err);
    }
  };

  const markAllNotificationsRead = async () => {
    if (!currentUser) return;
    setNotifications((prev) => prev.map((n) => ({ ...n, is_read: 1 })));
    try {
      await apiFetch('/api/notifications/read-all', { method: 'POST' });
      showToast('Notifications Cleared', 'All notifications marked as read.', 'info');
    } catch (err) {
      console.error('Failed to clear notifications:', err);
    }
  };

  const createComplaint = async (data: {
    computer_id: number;
    problem_category: string;
    priority: ComplaintPriority;
    description: string;
    attachment_filename?: string;
  }): Promise<Complaint> => {
    const res = await apiFetch<{ complaint: Complaint }>('/api/complaints', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    await fetchBootstrap();
    showToast(
      'Fault Ticket Raised',
      `${res.complaint.complaint_code} saved in SQLite. Technicians notified automatically.`,
      'success'
    );
    return res.complaint;
  };

  const acceptComplaint = async (complaintId: number) => {
    try {
      const res = await apiFetch<{ success: boolean; complaint: Complaint; message: string }>(
        `/api/complaints/${complaintId}/accept`,
        { method: 'POST' }
      );
      await fetchBootstrap();
      showToast('Ticket Claimed', `You have accepted ${res.complaint.complaint_code}.`, 'success');
      return { success: true, message: res.message };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to accept complaint.';
      showToast('Accept Failed', msg, 'danger');
      return { success: false, message: msg };
    }
  };

  const startRepair = async (complaintId: number) => {
    try {
      const res = await apiFetch<{ success: boolean; complaint: Complaint; message: string }>(
        `/api/complaints/${complaintId}/start`,
        { method: 'POST' }
      );
      await fetchBootstrap();
      showToast(
        'Repair Underway',
        `${res.complaint.complaint_code} marked as In Progress.`,
        'info'
      );
      return { success: true, message: res.message };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to start repair.';
      showToast('Action Failed', msg, 'danger');
      return { success: false, message: msg };
    }
  };

  const resolveComplaint = async (
    complaintId: number,
    data: {
      diagnosis: string;
      action_taken: string;
      parts_replaced: string;
      solution_description: string;
      repair_notes: string;
      computer_operational_status: ComputerStatus;
    }
  ) => {
    try {
      const res = await apiFetch<{ success: boolean; complaint: Complaint; message: string }>(
        `/api/complaints/${complaintId}/resolve`,
        {
          method: 'POST',
          body: JSON.stringify(data),
        }
      );
      await fetchBootstrap();
      showToast(
        'Workstation Repaired',
        `${res.complaint.complaint_code} resolved and maintenance logged in SQLite.`,
        'success'
      );
      return { success: true, message: res.message };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to resolve complaint.';
      showToast('Resolve Failed', msg, 'danger');
      return { success: false, message: msg };
    }
  };

  const updateTechnicianPhone = async (newPhone: string): Promise<boolean> => {
    if (!currentUser) return false;
    const cleanPhone = newPhone.trim();
    try {
      await apiFetch('/api/users/me/phone', {
        method: 'PATCH',
        body: JSON.stringify({ phone: cleanPhone }),
      });
      setCurrentUser((prev) => (prev ? { ...prev, phone: cleanPhone } : prev));
      await fetchBootstrap();
      showToast('Phone Updated', `SMS alert phone updated to ${cleanPhone}.`, 'success');
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to update phone.';
      showToast('Update Failed', msg, 'danger');
      return false;
    }
  };

  const addComputer = async (
    data: Omit<Computer, 'id' | 'is_active' | 'operational_status'>
  ): Promise<Computer> => {
    const res = await apiFetch<{ computer: Computer }>('/api/computers', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    await fetchBootstrap();
    showToast(
      'Computer Added',
      `Workstation ${res.computer.computer_id_code} saved to SQLite inventory.`,
      'success'
    );
    return res.computer;
  };

  const decommissionComputer = async (computerId: number, reason: string) => {
    await apiFetch(`/api/computers/${computerId}/decommission`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
    await fetchBootstrap();
    showToast('Workstation Decommissioned', 'Asset has been retired in inventory.', 'warning');
  };

  const replaceComputer = async (
    oldComputerId: number,
    newData: {
      computer_id_code: string;
      brand: string;
      model: string;
      serial_number: string;
      processor: string;
      ram: string;
      storage: string;
      os: string;
      reason: string;
      notes?: string;
    }
  ): Promise<Computer> => {
    const res = await apiFetch<{ computer: Computer }>(`/api/computers/${oldComputerId}/replace`, {
      method: 'POST',
      body: JSON.stringify(newData),
    });
    await fetchBootstrap();
    showToast(
      'Hardware Replaced',
      `Slot equipped with ${res.computer.computer_id_code}. History preserved.`,
      'success'
    );
    return res.computer;
  };

  const resetToDemoDefaults = async () => {
    try {
      await apiFetch('/api/admin/reset', { method: 'POST' });
      await fetchBootstrap();
      showToast(
        'Database Reset',
        'Complaints cleared and 360 workstations restored to Working state.',
        'info'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to reset database.';
      showToast('Reset Failed', msg, 'danger');
    }
  };

  return (
    <AppContext.Provider
      value={{
        currentUser,
        users,
        wings,
        floors,
        laboratories,
        computers,
        complaints,
        maintenanceRecords,
        notifications,
        auditLogs,
        smsLogs,
        replacements,
        theme,
        toasts,
        currentView,
        selectedComplaintCode,
        selectedComputerId,
        isLoadingData,
        initError,
        setCurrentView,
        setSelectedComplaintCode,
        setSelectedComputerId,
        switchUser,
        refreshData,
        retryInit: initSession,
        toggleTheme,
        showToast,
        removeToast,
        markNotificationRead,
        markAllNotificationsRead,
        createComplaint,
        acceptComplaint,
        startRepair,
        resolveComplaint,
        updateTechnicianPhone,
        addComputer,
        decommissionComputer,
        replaceComputer,
        resetToDemoDefaults,
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
};
