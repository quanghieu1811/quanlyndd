import React, { useState, useEffect, useMemo, useRef } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { ThemeProvider, useTheme } from './context/ThemeContext.tsx';
import {
  Student,
  PointRecord,
  NotificationItem,
  WeekLockConfig,
  RuleItem,
  ParentDocRequirement,
  ParentSubmission,
  StudentConfession,
  SchoolSystemConfig,
  SchoolClass,
  SupplementalScoreRequest,
  ScoreReport,
  FeatureSuggestion,
} from './types.ts';
import {
  subscribeStudents,
  subscribePointRecords,
  subscribeNotifications,
  subscribeWeekLocks,
  subscribeAllWeekLocks,
  subscribeScoringRules,
  subscribeParentDocRequirements,
  subscribeParentSubmissions,
  subscribeStudentConfessions,
  subscribeSystemConfig,
  subscribeSupplementalScoreRequests,
  subscribeScoreReports,
  subscribeFeatureSuggestions,
  canApproveSupplementalRequests,
  DEFAULT_SYSTEM_CONFIG,
  getCachedSystemConfig,
  finalizeAutoLock,
} from './services/db.ts';
import { Navbar } from './components/Navbar.tsx';
import { GroupScoreView } from './components/GroupScoreView.tsx';
import { ClassRankingView } from './components/ClassRankingView.tsx';
import { MonthlyRankingView } from './components/MonthlyRankingView.tsx';
import { StudentWeeklyProgressView } from './components/StudentWeeklyProgressView.tsx';
import { DashboardView } from './components/DashboardView.tsx';
import { ExportStudioView } from './components/ExportStudioView.tsx';
import { MailboxView } from './components/MailboxView.tsx';
import { WelcomeView } from './components/WelcomeView.tsx';
import { MobileScoreView } from './components/MobileScoreView.tsx';
import { ParentSubmissionDeskView } from './components/ParentSubmissionDeskView.tsx';
import { StudentConfessionsView } from './components/StudentConfessionsView.tsx';
import { LoginModal } from './components/LoginModal.tsx';
import { ChangePasswordModal } from './components/ChangePasswordModal.tsx';
import { RulesHandbookModal } from './components/RulesHandbookModal.tsx';
import { RulesManagementModal } from './components/RulesManagementModal.tsx';
import { StudentManagementModal } from './components/StudentManagementModal.tsx';
import { NotificationCenterModal } from './components/NotificationCenterModal.tsx';
import { CreateNotificationModal } from './components/CreateNotificationModal.tsx';
import { WeekLockSettingsModal } from './components/WeekLockSettingsModal.tsx';
import { CityScienceContestModal } from './components/CityScienceContestModal.tsx';
import { SystemSettingsModal } from './components/SystemSettingsModal.tsx';
import { SecurityCenterModal } from './components/SecurityCenterModal.tsx';
import { IdleTimeoutModal } from './components/IdleTimeoutModal.tsx';
import { AiAssistantModal } from './components/AiAssistantModal.tsx';
import { AiAssistantFab } from './components/AiAssistantFab.tsx';
import { PresentationControlView } from './components/PresentationControlView.tsx';
import { PresentationStageView } from './components/PresentationStageView.tsx';
import { OfflineIndicator } from './components/OfflineIndicator.tsx';
import {
  isPushPreferenceEnabled,
  showLocalServiceWorkerNotification,
  subscribeForegroundFcmMessages,
} from './services/fcm.ts';
import { PILOT_CLASSES } from './data/schoolClasses.ts';
import { ALL_DEFAULT_RULES, ALL_DEFAULT_RULES_6A1 } from './data/rulesData.ts';

import { detectCurrentAcademicWeek } from './utils/academicWeeks.ts';
import {
  parseRoute,
  pushRoute,
  replaceRoute,
  AppTab,
  AppModalRoute,
} from './utils/router.ts';
import { Loader2, Bell, AlertTriangle, Clock, X, ArrowRight, Lock } from 'lucide-react';

function MainContent() {
  const {
    currentUser,
    pendingGoogleUser,
    mustChangePassword,
    isTeacherOrAdmin,
    loading: authLoading,
  } = useAuth();
  const initialRoute = useMemo(() => parseRoute(), []);

  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  );

  const [activeTab, setActiveTabState] = useState<AppTab>(() => {
    return initialRoute.tab === 'mobile_scores' ? 'welcome' : initialRoute.tab;
  });
  const [currentWeek, setCurrentWeek] = useState<number>(() =>
    detectCurrentAcademicWeek(new Date(), getCachedSystemConfig().startDate)
  );
  const [students, setStudents] = useState<Student[]>([]);
  const [records, setRecords] = useState<PointRecord[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [weekLocks, setWeekLocks] = useState<Record<number, WeekLockConfig>>({});
  const [allWeekLocks, setAllWeekLocks] = useState<Record<string, WeekLockConfig>>({});
  const [dataLoading, setDataLoading] = useState<boolean>(true);
  const [dismissedBannerId, setDismissedBannerId] = useState<string | null>(null);
  const [selectedStudentIdForProgress, setSelectedStudentIdForProgress] = useState<string | null>(
    initialRoute.subParam || null
  );
  const [studentProgressSubMode, setStudentProgressSubMode] = useState<
    'matrix' | 'monthly_leaderboard' | 'detail' | 'comparison'
  >(initialRoute.subParam ? 'detail' : 'matrix');

  const [rules, setRules] = useState<RuleItem[]>([]);
  const [isRulesManagementOpen, setIsRulesManagementOpen] = useState<boolean>(false);
  const [isStudentManagementOpen, setIsStudentManagementOpen] = useState<boolean>(false);
  const [selectedClassId, setSelectedClassId] = useState<string>('8A1');
  const [isCityContestOpen, setIsCityContestOpen] = useState<boolean>(false);

  const [systemConfig, setSystemConfig] = useState<SchoolSystemConfig>(() => getCachedSystemConfig());
  const [isSystemSettingsOpen, setIsSystemSettingsOpen] = useState<boolean>(false);
  const [isSecurityCenterOpen, setIsSecurityCenterOpen] = useState<boolean>(false);

  const [scoreReports, setScoreReports] = useState<ScoreReport[]>([]);
  const [featureSuggestions, setFeatureSuggestions] = useState<FeatureSuggestion[]>([]);

  // Track initial one-time preload of all collections when website opens
  const initialLoadedStreamsRef = useRef<Set<string>>(new Set());
  const hasCompletedInitialLoadRef = useRef<boolean>(false);
  const markStreamLoaded = (streamKey: string) => {
    if (hasCompletedInitialLoadRef.current) return;
    initialLoadedStreamsRef.current.add(streamKey);
    const requiredStreams = [
      'systemConfig',
      'students',
      'rules',
      'records',
      'notifications',
      'supplementalRequests',
      'parentDocRequirements',
      'parentSubmissions',
      'studentConfessions',
      'scoreReports',
      'featureSuggestions',
      'weekLocks',
      'allWeekLocks',
    ];
    if (requiredStreams.every((k) => initialLoadedStreamsRef.current.has(k))) {
      hasCompletedInitialLoadRef.current = true;
      setDataLoading(false);
    }
  };

  // Safety timeout so offline/slow collections never leave the initial loading screen stuck
  useEffect(() => {
    const timer = setTimeout(() => {
      if (!hasCompletedInitialLoadRef.current) {
        hasCompletedInitialLoadRef.current = true;
        setDataLoading(false);
      }
    }, 5000);
    return () => clearTimeout(timer);
  }, []);

  // Auto switch class when user logs in if user has an assigned classId
  useEffect(() => {
    if (currentUser?.classId) {
      setSelectedClassId(currentUser.classId);
    }
  }, [currentUser?.classId]);

  // Selected class full details
  const selectedClass = useMemo(() => {
    const list = (systemConfig.classes && systemConfig.classes.length > 0)
      ? systemConfig.classes
      : PILOT_CLASSES;
    return list.find((c) => c.id === selectedClassId) || list[0];
  }, [systemConfig.classes, selectedClassId]);

  // Scoped student and record lists for currently selected class
  const currentClassStudents = useMemo(() => {
    return (students || []).filter((s) => s && (s.classId || '8A1') === selectedClassId);
  }, [students, selectedClassId]);

  const currentClassRecords = useMemo(() => {
    return (records || []).filter((r) => {
      if (!r) return false;
      const recordClass = r.classId || '8A1';
      if (recordClass === selectedClassId) return true;
      const matchedStudent = (students || []).find(
        (s) => s && s.id === r.studentId && (s.classId || '8A1') === selectedClassId
      );
      if (matchedStudent) return true;
      return false;
    });
  }, [records, selectedClassId, students]);

  const currentClassRules = useMemo(() => {
    const filtered = rules.filter((r) => (r.classId || '8A1') === selectedClassId);
    let baseRules: RuleItem[] = [];
    if (filtered.length === 0) {
      if (selectedClassId === '6A1') {
        baseRules = ALL_DEFAULT_RULES_6A1;
      } else {
        baseRules = ALL_DEFAULT_RULES;
      }
    } else {
      baseRules = filtered;
    }

    return baseRules.map((r) => {
      let refDoc = r.referenceDoc;
      if (r.category === 'school_penalty' || refDoc === 'THCS Nguyễn Đăng Đạo') {
        refDoc = 'THCS Nguyễn Đăng Đạo';
      } else if (!refDoc || refDoc === '8A1' || refDoc === 'Nội quy 8A1') {
        refDoc = selectedClassId;
      }
      return {
        ...r,
        classId: r.classId || selectedClassId,
        referenceDoc: refDoc,
      };
    });
  }, [rules, selectedClassId]);

  // Mục 6 & Mục 7 states & Đơn xin nhập điểm bổ sung
  const [parentDocRequirements, setParentDocRequirements] = useState<ParentDocRequirement[]>([]);
  const [parentSubmissions, setParentSubmissions] = useState<ParentSubmission[]>([]);
  const [studentConfessions, setStudentConfessions] = useState<StudentConfession[]>([]);
  const [supplementalRequests, setSupplementalRequests] = useState<SupplementalScoreRequest[]>([]);
  const [mailboxSubTab, setMailboxSubTab] = useState<'reports' | 'suggestions' | 'supplemental'>('reports');

  // Modals initialized based on current URL path
  const [isLoginOpen, setIsLoginOpen] = useState<boolean>(initialRoute.modal === 'login');
  const [loginPromptMessage, setLoginPromptMessage] = useState<string | null>(null);
  const [isPasswordModalOpen, setIsPasswordModalOpen] = useState<boolean>(
    initialRoute.modal === 'change_password'
  );
  const [isRulesModalOpen, setIsRulesModalOpen] = useState<boolean>(initialRoute.modal === 'rules');
  const [isNotifsCenterOpen, setIsNotifsCenterOpen] = useState<boolean>(
    initialRoute.modal === 'notifications'
  );
  const [isCreateNotifOpen, setIsCreateNotifOpen] = useState<boolean>(false);
  const [isWeekLockModalOpen, setIsWeekLockModalOpen] = useState<boolean>(
    initialRoute.modal === 'week_lock'
  );
  const [isAiAssistantOpen, setIsAiAssistantOpen] = useState<boolean>(false);


  // Central navigation handler: updates state and syncs browser URL
  const handleNavigateTab = (tab: string, subParam?: string) => {
    const rawTab = tab as AppTab;
    const targetTab: AppTab = rawTab === 'mobile_scores' ? 'welcome' : rawTab;
    setActiveTabState(targetTab);
    pushRoute(targetTab, null, subParam);
  };

  // Keep viewport mode synced in real time with actual browser window width (< 768px = mobile, >= 768px = desktop)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mql = window.matchMedia('(max-width: 767px)');

    const syncViewport = () => {
      const nextIsMobile = window.innerWidth < 768 || mql.matches;
      setIsMobileViewport(nextIsMobile);
    };

    syncViewport();
    window.addEventListener('resize', syncViewport);
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', syncViewport);
    } else {
      mql.addListener(syncViewport);
    }

    return () => {
      window.removeEventListener('resize', syncViewport);
      if (typeof mql.removeEventListener === 'function') {
        mql.removeEventListener('change', syncViewport);
      } else {
        mql.removeListener(syncViewport);
      }
    };
  }, []);

  const handleOpenMailboxSupplemental = () => {
    setMailboxSubTab('supplemental');
    handleNavigateTab('mailbox');
  };

  const handleViewStudentProgress = (student: Student) => {
    setSelectedStudentIdForProgress(student.id);
    setStudentProgressSubMode('detail');
    handleNavigateTab('student_progress', student.id);
  };

  // Listen to popstate event (browser Back / Forward buttons)
  useEffect(() => {
    const handlePopState = () => {
      const parsed = parseRoute();
      setActiveTabState(parsed.tab === 'mobile_scores' ? 'welcome' : parsed.tab);
      setIsLoginOpen(parsed.modal === 'login');
      setIsPasswordModalOpen(parsed.modal === 'change_password');
      setIsRulesModalOpen(parsed.modal === 'rules');
      setIsNotifsCenterOpen(parsed.modal === 'notifications');
      setIsWeekLockModalOpen(parsed.modal === 'week_lock');
      if (parsed.subParam) {
        setSelectedStudentIdForProgress(parsed.subParam);
        setStudentProgressSubMode('detail');
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // Sync document title with current section / modal
  useEffect(() => {
    const titleMap: Partial<Record<AppTab, string>> = {
      welcome: 'Trang Chủ',
      mobile_scores: 'Xem Điểm Điện Thoại',
      group_1: 'Sổ Điểm Tổ 1',
      group_2: 'Sổ Điểm Tổ 2',
      group_3: 'Sổ Điểm Tổ 3',
      group_4: 'Sổ Điểm Tổ 4',
      class_ranking: 'Xếp Loại Thi Đua Các Tổ',
      monthly_ranking: 'Xếp Hạng Thi Đua Hàng Tháng',
      student_progress: 'Tiến Trình & Ma Trận Điểm 35 Tuần',
      dashboard: 'Dashboard Quản Trị',
      export_results: 'In Báo Cáo & Xuất Poster A4',
      mailbox: 'Hòm Thư Báo Cáo & Góp Ý',
      parent_submissions: 'Cổng Nộp Hồ Sơ PHHS',
      student_confessions: 'Tâm Tư Của Em',
      presentation_control: 'Điều Khiển Trình Chiếu Sinh Hoạt Lớp',
      presentation_stage: 'Màn Hình Máy Chiếu Sinh Hoạt Lớp',
    };

    let sectionName = titleMap[activeTab] || 'Quản lý Điểm số';
    if (currentUser && mustChangePassword) sectionName = 'Bắt Buộc Đổi Mật Khẩu';
    else if (isLoginOpen) sectionName = 'Đăng Nhập';
    else if (isRulesModalOpen) sectionName = 'Khung Điểm & Nội Quy';
    else if (isNotifsCenterOpen) sectionName = 'Thông Báo Lớp';
    else if (isPasswordModalOpen) sectionName = 'Đổi Mật Khẩu';
    else if (isWeekLockModalOpen) sectionName = 'Cài Đặt Khóa Sổ';

    const currentClassName = selectedClass?.name || `Lớp ${selectedClassId}`;
    const schoolLabel = systemConfig.schoolShortName || 'THCS Nguyễn Đăng Đạo';
    document.title = `${sectionName} • ${currentClassName} - ${schoolLabel}`;
  }, [
    activeTab,
    selectedClassId,
    selectedClass?.name,
    systemConfig.schoolShortName,
    isLoginOpen,
    isRulesModalOpen,
    isNotifsCenterOpen,
    isPasswordModalOpen,
    isWeekLockModalOpen,
    currentUser,
    mustChangePassword,
  ]);

  // Modal Open / Close handlers synced with URL
  const handleOpenLogin = (message?: string) => {
    setLoginPromptMessage(message || null);
    setIsLoginOpen(true);
    pushRoute(activeTab, 'login');
  };

  const handleCloseLogin = () => {
    setIsLoginOpen(false);
    setLoginPromptMessage(null);
    replaceRoute(activeTab, null);
  };

  const handleOpenRules = () => {
    setIsRulesModalOpen(true);
    pushRoute(activeTab, 'rules');
  };

  const handleCloseRules = () => {
    setIsRulesModalOpen(false);
    replaceRoute(activeTab, null);
  };

  const handleOpenChangePassword = () => {
    if (!currentUser) {
      handleOpenLogin('Vui lòng đăng nhập để đổi mật khẩu tài khoản.');
    } else {
      setIsPasswordModalOpen(true);
      pushRoute(activeTab, 'change_password');
    }
  };

  const handleCloseChangePassword = () => {
    if (currentUser && mustChangePassword) return;
    setIsPasswordModalOpen(false);
    replaceRoute(activeTab, null);
  };

  const handleOpenNotifications = () => {
    setIsNotifsCenterOpen(true);
    pushRoute(activeTab, 'notifications');
  };

  const handleCloseNotifications = () => {
    setIsNotifsCenterOpen(false);
    replaceRoute(activeTab, null);
  };

  const handleOpenWeekLockModal = () => {
    if (!currentUser) {
      handleOpenLogin('Vui lòng đăng nhập với tài khoản Quản lý để cài đặt lịch khóa sổ điểm.');
    } else {
      setIsWeekLockModalOpen(true);
      pushRoute(activeTab, 'week_lock');
    }
  };

  const handleCloseWeekLockModal = () => {
    setIsWeekLockModalOpen(false);
    replaceRoute(activeTab, null);
  };

  const handleOpenSecurityCenter = () => {
    if (!isTeacherOrAdmin) {
      handleOpenLogin('Vui lòng đăng nhập bằng tài khoản Admin hoặc GVCN để truy cập Trung tâm Bảo mật.');
      return;
    }
    setIsSecurityCenterOpen(true);
  };

  // Close login modal if user logs in, or open linking modal if first-time Gmail needs linking
  useEffect(() => {
    if (currentUser && isLoginOpen) {
      handleCloseLogin();
      handleNavigateTab('welcome');
    } else if (pendingGoogleUser && !currentUser && !isLoginOpen) {
      setIsLoginOpen(true);
    }
  }, [currentUser, pendingGoogleUser]);

  // 1. Eagerly load ALL global datasets once when website opens (no lazy-loading on tab/modal click)
  useEffect(() => {
    const unsubConfig = subscribeSystemConfig((cfg) => {
      setSystemConfig(cfg);
      markStreamLoaded('systemConfig');
    });

    const unsubNotifs = subscribeNotifications((newNotifs) => {
      setNotifications(newNotifs);
      markStreamLoaded('notifications');
    });

    const unsubSupp = subscribeSupplementalScoreRequests((list) => {
      setSupplementalRequests(list);
      markStreamLoaded('supplementalRequests');
    });

    const unsubDocReqs = subscribeParentDocRequirements((newReqs) => {
      setParentDocRequirements(newReqs);
      markStreamLoaded('parentDocRequirements');
    });

    const unsubParentSubs = subscribeParentSubmissions((newSubs) => {
      setParentSubmissions(newSubs);
      markStreamLoaded('parentSubmissions');
    });

    const unsubConfessions = subscribeStudentConfessions((newConfessions) => {
      setStudentConfessions(newConfessions);
      markStreamLoaded('studentConfessions');
    });

    const unsubReports = subscribeScoreReports((newReports) => {
      setScoreReports(newReports);
      markStreamLoaded('scoreReports');
    });

    const unsubSuggestions = subscribeFeatureSuggestions((newSuggestions) => {
      setFeatureSuggestions(newSuggestions);
      markStreamLoaded('featureSuggestions');
    });

    const unsubAllLocks = subscribeAllWeekLocks((newAllLocks) => {
      setAllWeekLocks(newAllLocks);
      markStreamLoaded('allWeekLocks');
    });

    return () => {
      if (unsubConfig) unsubConfig();
      if (unsubNotifs) unsubNotifs();
      if (unsubSupp) unsubSupp();
      if (unsubDocReqs) unsubDocReqs();
      if (unsubParentSubs) unsubParentSubs();
      if (unsubConfessions) unsubConfessions();
      if (unsubReports) unsubReports();
      if (unsubSuggestions) unsubSuggestions();
      if (unsubAllLocks) unsubAllLocks();
    };
  }, []);

  // Real-time Service Worker & FCM Foreground Push Notification Handler
  const knownNotifIdsRef = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (knownNotifIdsRef.current === null) {
      if (notifications.length > 0 || hasCompletedInitialLoadRef.current) {
        knownNotifIdsRef.current = new Set(notifications.map((n) => n.id));
      }
      return;
    }

    const unseenNew = notifications.filter((n) => !knownNotifIdsRef.current!.has(n.id));
    notifications.forEach((n) => knownNotifIdsRef.current!.add(n.id));

    if (
      unseenNew.length > 0 &&
      isPushPreferenceEnabled() &&
      typeof Notification !== 'undefined' &&
      Notification.permission === 'granted'
    ) {
      const latest = unseenNew[0];
      // Respect target class and private targetUsernames before popping OS notification
      const matchesClass = !latest.classId || latest.classId === selectedClassId;
      const matchesAudience =
        !latest.targetUsernames ||
        latest.targetUsernames.length === 0 ||
        (currentUser &&
          (latest.targetUsernames.includes(currentUser.username) ||
            latest.targetUsernames.includes(currentUser.role)));
      if (matchesClass && matchesAudience) {
        showLocalServiceWorkerNotification({
          title: latest.title || 'Thông báo mới từ hệ thống',
          body: latest.message || 'Bạn có thông báo mới.',
          url: '/thong-bao',
          tag: latest.id,
        }).catch(() => {});
      }
    }
  }, [notifications, selectedClassId, currentUser]);

  useEffect(() => {
    let unsubFcm: (() => void) | undefined;
    let active = true;
    subscribeForegroundFcmMessages((payload) => {
      if (!active) return;
      const title = payload.notification?.title || payload.data?.title || 'Thông báo mới';
      const body = payload.notification?.body || payload.data?.body || '';
      const tag = payload.data?.notifId || `fcm-fg-${Date.now()}`;
      showLocalServiceWorkerNotification({ title, body, url: '/thong-bao', tag }).catch(() => {});
    }).then((fn) => {
      if (active) unsubFcm = fn;
      else fn();
    }).catch(() => {});
    return () => {
      active = false;
      unsubFcm?.();
    };
  }, []);

  // 2. Eagerly load class-scoped datasets (Students, Scoring Rules, Point Records, Week Locks) immediately
  useEffect(() => {
    const unsubStudents = subscribeStudents((newStudents) => {
      setStudents(newStudents);
      markStreamLoaded('students');
    }, selectedClassId);

    const unsubRules = subscribeScoringRules((newRules) => {
      setRules(newRules);
      markStreamLoaded('rules');
    }, selectedClassId);

    const unsubRecords = subscribePointRecords((newRecords) => {
      setRecords(newRecords);
      markStreamLoaded('records');
    }, selectedClassId);

    const unsubLocks = subscribeWeekLocks(selectedClassId, (newLocks) => {
      setWeekLocks(newLocks);
      markStreamLoaded('weekLocks');
    });

    return () => {
      if (unsubStudents) unsubStudents();
      if (unsubRules) unsubRules();
      if (unsubRecords) unsubRecords();
      if (unsubLocks) unsubLocks();
    };
  }, [selectedClassId]);

  // Lazy Auto-Lock Sweeper: Solidifies dynamic deadlines into permanent locks in Firestore
  // Lazy Auto-Lock Sweeper: Solidifies dynamic deadlines into permanent locks in Firestore
  // This ensures that even if a GVCN is not online, the first user (even a student) 
  // to visit after the deadline will trigger the official lock status for everyone.
  useEffect(() => {
    const checkAndFinalize = async () => {
      const now = Date.now();
      // Combine allWeekLocks and current class weekLocks to ensure immediate reactivity
      const lockList = { ...allWeekLocks };
      if (weekLocks && selectedClassId) {
        Object.values(weekLocks).forEach((cfg) => {
          const docId = `${selectedClassId}_week_${cfg.week}`;
          lockList[docId] = { ...cfg, classId: selectedClassId };
        });
      }

      for (const config of Object.values(lockList)) {
        if (
          config.autoLockEnabled && 
          config.lockDeadline && 
          !config.isLocked
        ) {
          const deadlineTime = new Date(config.lockDeadline).getTime();
          if (!isNaN(deadlineTime) && deadlineTime <= now) {
            try {
              const weekNum = Number(config.week);
              const classId = config.classId || selectedClassId || '8A1';
              await finalizeAutoLock(weekNum, classId, config.lockDeadline);
            } catch (err) {
              console.warn(`Auto-lock finalize failed for ${config.classId} week ${config.week}:`, err);
            }
          }
        }
      }
    };

    // Run every 15 seconds to keep enforcement fresh without heavy polling
    const interval = setInterval(checkAndFinalize, 15000);
    checkAndFinalize(); // Run immediately on mount or config change

    return () => clearInterval(interval);
  }, [allWeekLocks, weekLocks, selectedClassId]);

  // Auto-lock state updates reactively via Firestore snapshot subscriptions above


  // Compute live ranking of the 4 groups for currentWeek in the active class
  const allGroupsRanking = useMemo(() => {
    const list = [1, 2, 3, 4].map((gNum) => {
      const gStudents = currentClassStudents.filter((s) => s.group === gNum);
      const studentCount = gStudents.length || 9;
      const gStudentIds = new Set(gStudents.map(s => s.id));
      const gStudentNames = new Set(gStudents.map(s => s.name));

      const gRecords = currentClassRecords.filter((r) => 
        r.week === currentWeek && 
        (gStudentIds.has(r.studentId) || gStudentNames.has(r.studentName))
      );
      
      const plus = gRecords.filter((r) => r.type === 'plus').reduce((sum, r) => sum + r.points, 0);
      const minus = gRecords.filter((r) => r.type === 'minus').reduce((sum, r) => sum + r.points, 0);
      const classBaseScore = selectedClass?.baseScore ?? 100;
      const baseTotal = gStudents.reduce((sum, s) => sum + (s.baseScore ?? classBaseScore), 0);
      const total = baseTotal + plus - minus;
      const averageScore = Number((total / studentCount).toFixed(2));
      return { group: gNum, averageScore, total };
    });

    list.sort((a, b) => b.averageScore - a.averageScore || b.total - a.total);

    return list.map((item) => ({
      group: item.group,
      averageScore: item.averageScore,
      rank: list.findIndex((g) => g.averageScore === item.averageScore && g.total === item.total) + 1,
    }));
  }, [currentClassStudents, currentClassRecords, currentWeek]);

  // Unread notification count for current user (respecting privacy and target recipients)
  const unreadNotifsCount = useMemo(() => {
    const username = currentUser?.username;
    const role = currentUser?.role;
    const assignedGroup = currentUser?.assignedGroup;

    return notifications.filter((n) => {
      // Do not count point log additions/deletions as main banner notifications
      if (n.type === 'score_added' || n.type === 'score_deleted') return false;

      // Privacy gate: if notification is targeted to specific accounts (e.g. only admin for feature suggestions, or 5 roles for score reports)
      if (n.targetUsernames && n.targetUsernames.length > 0) {
        if (!username || !n.targetUsernames.includes(username)) {
          return false;
        }
      }

      // Audience gate
      if (role === 'phhs') {
        if (n.targetAudience === 'cadre' || n.targetAudience === 'students') {
          return false;
        }
        if (n.targetGroup && n.targetGroup !== 'all' && n.targetGroup !== assignedGroup) {
          return false;
        }
      }

      return !Array.isArray(n.readBy) || !n.readBy.includes(username || 'anonymous');
    }).length;
  }, [notifications, currentUser]);

  // Pending supplemental requests count badge for approvers (Admin, GVCN, Lớp trưởng)
  const pendingSupplementalCountForNavbar = useMemo(() => {
    if (!currentUser || !canApproveSupplementalRequests(currentUser.role)) return 0;
    const isAdminUser = currentUser.role === 'admin';
    const userClassId = currentUser.classId || selectedClassId || '8A1';
    return supplementalRequests.filter(
      (r) => r.status === 'pending' && (isAdminUser || (r.classId || '8A1') === userClassId)
    ).length;
  }, [supplementalRequests, currentUser, selectedClassId]);

  // Top urgent announcement banner (only manual important notices, never auto system notices)
  const urgentAnnouncement = useMemo(() => {
    const username = currentUser?.username;
    const important = notifications.find((n) => {
      if (!n.isImportant || n.id === dismissedBannerId) return false;
      if (
        n.type === 'system' ||
        n.type === 'score_report' ||
        n.type === 'feature_suggestion' ||
        n.type === 'supplemental_request'
      ) {
        return false;
      }
      if (n.targetUsernames && n.targetUsernames.length > 0) {
        if (!username || !n.targetUsernames.includes(username)) return false;
      }
      return true;
    });
    return important || null;
  }, [notifications, dismissedBannerId, currentUser]);

  const isForcedPasswordGate = Boolean(currentUser && mustChangePassword);

  if (activeTab === 'presentation_stage') {
    return (
      <>
        <div
          aria-hidden={isForcedPasswordGate}
          className={isForcedPasswordGate ? 'pointer-events-none select-none blur-[2px]' : undefined}
        >
          <PresentationStageView
            students={currentClassStudents}
            records={currentClassRecords}
            systemConfig={systemConfig}
            selectedClass={selectedClass}
            weekLocks={weekLocks}
            currentWeek={currentWeek}
            selectedClassId={selectedClassId}
            onSyncClassAndWeek={(syncedClassId, syncedWeek) => {
              if (syncedClassId && syncedClassId !== selectedClassId) {
                setSelectedClassId(syncedClassId);
              }
              if (syncedWeek && syncedWeek !== currentWeek) {
                setCurrentWeek(syncedWeek);
              }
            }}
          />
        </div>
        {isForcedPasswordGate && (
          <ChangePasswordModal
            isOpen={true}
            forcedMode={true}
            onClose={handleCloseChangePassword}
          />
        )}
      </>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-100 flex flex-col font-sans transition-colors duration-200">
      <div
        aria-hidden={isForcedPasswordGate}
        className={`flex-1 flex flex-col ${
          isForcedPasswordGate ? 'pointer-events-none select-none blur-[2px]' : ''
        }`}
      >
      {isMobileViewport && activeTab !== 'presentation_control' ? (
        <MobileScoreView
          activeTab={activeTab}
          onNavigateTab={handleNavigateTab}
          studentProgressSubMode={studentProgressSubMode}
          onSelectStudentProgressSubMode={(subMode) => setStudentProgressSubMode(subMode)}
          selectedStudentIdForProgress={selectedStudentIdForProgress}
          onSelectStudentForProgress={(sid) => setSelectedStudentIdForProgress(sid)}
          currentWeek={currentWeek}
          setCurrentWeek={setCurrentWeek}
          students={currentClassStudents}
          records={currentClassRecords}
          rules={currentClassRules}
          weekLocks={weekLocks}
          selectedClassId={selectedClassId}
          onSelectClass={setSelectedClassId}
          selectedClass={selectedClass}
          systemConfig={systemConfig}
          notifications={notifications}
          unreadNotifsCount={unreadNotifsCount}
          urgentAnnouncement={urgentAnnouncement}
          onDismissUrgentBanner={(id) => setDismissedBannerId(id)}
          supplementalRequests={supplementalRequests}
          pendingSupplementalCount={pendingSupplementalCountForNavbar}
          mailboxSubTab={mailboxSubTab}
          setMailboxSubTab={setMailboxSubTab}
          onNavigateToMailboxSupplemental={handleOpenMailboxSupplemental}
          parentDocRequirements={parentDocRequirements}
          parentSubmissions={parentSubmissions.filter(
            (s) => (s.classId || '8A1') === selectedClassId
          )}
          studentConfessions={studentConfessions.filter(
            (c) => (c.classId || '8A1') === selectedClassId
          )}
          scoreReports={scoreReports}
          featureSuggestions={featureSuggestions}
          onOpenNotifications={handleOpenNotifications}
          onOpenCreateNotif={() => {
            if (!currentUser) {
              handleOpenLogin('Vui lòng đăng nhập với tài khoản Quản lý để phát thông báo cho lớp.');
            } else {
              setIsCreateNotifOpen(true);
            }
          }}
          onOpenRules={handleOpenRules}
          onOpenRulesManagement={() => setIsRulesManagementOpen(true)}
          onOpenStudentManagement={() => setIsStudentManagementOpen(true)}
          onOpenLogin={handleOpenLogin}
          onOpenChangePassword={handleOpenChangePassword}
          onOpenWeekLockModal={handleOpenWeekLockModal}
          onOpenCityContest={() => setIsCityContestOpen(true)}
          onOpenSystemSettings={() => setIsSystemSettingsOpen(true)}
          onOpenSecurityCenter={handleOpenSecurityCenter}
          onOpenAiAssistant={() => setIsAiAssistantOpen(true)}
        />
      ) : (
        <>
          {/* Top Header & Navigation */}
          <Navbar
            activeTab={activeTab}
            setActiveTab={handleNavigateTab}
            currentWeek={currentWeek}
            setCurrentWeek={setCurrentWeek}
            onOpenRules={handleOpenRules}
            onOpenChangePassword={handleOpenChangePassword}
            onOpenLogin={() => handleOpenLogin()}
            unreadNotifsCount={unreadNotifsCount}
            onOpenNotifications={handleOpenNotifications}
            onOpenCreateNotif={() => {
              if (!currentUser) {
                handleOpenLogin('Vui lòng đăng nhập với tài khoản Quản lý để phát thông báo cho lớp.');
              } else {
                setIsCreateNotifOpen(true);
              }
            }}
            weekLocks={weekLocks}
            onOpenWeekLockModal={handleOpenWeekLockModal}
            studentProgressSubMode={studentProgressSubMode}
            onSelectStudentProgressSubMode={(subMode) => {
              setStudentProgressSubMode(subMode);
              handleNavigateTab('student_progress');
            }}
            selectedClassId={selectedClassId}
            onSelectClass={setSelectedClassId}
            onOpenCityContest={() => setIsCityContestOpen(true)}
            systemConfig={systemConfig}
            onOpenSystemSettings={() => setIsSystemSettingsOpen(true)}
            onOpenSecurityCenter={handleOpenSecurityCenter}
            students={currentClassStudents}
            onOpenAiAssistant={() => setIsAiAssistantOpen(true)}
            pendingSupplementalCount={pendingSupplementalCountForNavbar}
          />

          {/* Main Container */}
          <main className="flex-1 w-full px-4 sm:px-6 lg:px-8 xl:px-10 py-4 sm:py-6 space-y-4">
        {/* Urgent Announcement Banner if active */}
        {urgentAnnouncement && (
          <div className="bg-gradient-to-r from-blue-700 via-indigo-700 to-blue-800 text-white p-3 sm:p-3.5 rounded-2xl shadow-sm flex items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="w-7 h-7 rounded-xl bg-white/20 flex items-center justify-center shrink-0">
                <Clock className="w-3.5 h-3.5 text-white" />
              </span>
              <div className="truncate">
                <span className="font-black text-amber-300 mr-2">
                  [THÔNG BÁO: {urgentAnnouncement.title}]
                </span>
                <span className="text-white/90 font-medium">
                  {urgentAnnouncement.message}
                </span>
              </div>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                onClick={() => setIsNotifsCenterOpen(true)}
                className="px-2.5 py-1 rounded-lg bg-white/20 hover:bg-white/30 text-white font-bold transition text-[11px] cursor-pointer"
              >
                Chi tiết
              </button>
              <button
                onClick={() => setDismissedBannerId(urgentAnnouncement.id)}
                className="p-1 rounded-lg hover:bg-white/20 text-white/70 hover:text-white transition cursor-pointer"
                title="Đóng thông báo"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {/* Render View Based on Active Tab */}
        {activeTab === 'welcome' && (
          <WelcomeView
            currentWeek={currentWeek}
            setCurrentWeek={setCurrentWeek}
            students={currentClassStudents}
            records={currentClassRecords}
            notifications={notifications}
            weekLocks={weekLocks}
            onNavigateTab={(tab) => handleNavigateTab(tab)}
            onOpenRules={handleOpenRules}
            onOpenNotifications={handleOpenNotifications}
            onOpenLogin={() => handleOpenLogin()}
            systemConfig={systemConfig}
            selectedClassId={selectedClassId}
            selectedClass={selectedClass}
          />
        )}



        {activeTab === 'group_1' && (
          <GroupScoreView
            groupNumber={1}
            currentWeek={currentWeek}
            students={currentClassStudents}
            records={currentClassRecords}
            rules={currentClassRules}
            allGroupsRanking={allGroupsRanking}
            onOpenRules={handleOpenRules}
            weekLocks={weekLocks}
            onOpenWeekLockModal={handleOpenWeekLockModal}
            onOpenLogin={handleOpenLogin}
            onViewStudentProgress={handleViewStudentProgress}
            classId={selectedClassId}
            systemConfig={systemConfig}
            selectedClass={selectedClass}
            supplementalRequests={supplementalRequests}
            onNavigateToMailboxSupplemental={handleOpenMailboxSupplemental}
          />
        )}

        {activeTab === 'group_2' && (
          <GroupScoreView
            groupNumber={2}
            currentWeek={currentWeek}
            students={currentClassStudents}
            records={currentClassRecords}
            rules={currentClassRules}
            allGroupsRanking={allGroupsRanking}
            onOpenRules={handleOpenRules}
            weekLocks={weekLocks}
            onOpenWeekLockModal={handleOpenWeekLockModal}
            onOpenLogin={handleOpenLogin}
            onViewStudentProgress={handleViewStudentProgress}
            classId={selectedClassId}
            systemConfig={systemConfig}
            selectedClass={selectedClass}
            supplementalRequests={supplementalRequests}
            onNavigateToMailboxSupplemental={handleOpenMailboxSupplemental}
          />
        )}

        {activeTab === 'group_3' && (
          <GroupScoreView
            groupNumber={3}
            currentWeek={currentWeek}
            students={currentClassStudents}
            records={currentClassRecords}
            rules={currentClassRules}
            allGroupsRanking={allGroupsRanking}
            onOpenRules={handleOpenRules}
            weekLocks={weekLocks}
            onOpenWeekLockModal={handleOpenWeekLockModal}
            onOpenLogin={handleOpenLogin}
            onViewStudentProgress={handleViewStudentProgress}
            classId={selectedClassId}
            systemConfig={systemConfig}
            selectedClass={selectedClass}
            supplementalRequests={supplementalRequests}
            onNavigateToMailboxSupplemental={handleOpenMailboxSupplemental}
          />
        )}

        {activeTab === 'group_4' && (
          <GroupScoreView
            groupNumber={4}
            currentWeek={currentWeek}
            students={currentClassStudents}
            records={currentClassRecords}
            rules={currentClassRules}
            allGroupsRanking={allGroupsRanking}
            onOpenRules={handleOpenRules}
            weekLocks={weekLocks}
            onOpenWeekLockModal={handleOpenWeekLockModal}
            onOpenLogin={handleOpenLogin}
            onViewStudentProgress={handleViewStudentProgress}
            classId={selectedClassId}
            systemConfig={systemConfig}
            selectedClass={selectedClass}
            supplementalRequests={supplementalRequests}
            onNavigateToMailboxSupplemental={handleOpenMailboxSupplemental}
          />
        )}

        {activeTab === 'class_ranking' && (
          <ClassRankingView
            currentWeek={currentWeek}
            students={currentClassStudents}
            records={currentClassRecords}
            onSelectGroup={(g) => handleNavigateTab(`group_${g}`)}
            onOpenRules={handleOpenRules}
            onNavigateToMonthlyRanking={() => handleNavigateTab('monthly_ranking')}
            onViewStudentProgress={handleViewStudentProgress}
            systemConfig={systemConfig}
            selectedClassId={selectedClassId}
            selectedClass={selectedClass}
            onOpenLogin={handleOpenLogin}
          />
        )}

        {activeTab === 'monthly_ranking' && (
          <MonthlyRankingView
            currentWeek={currentWeek}
            students={currentClassStudents}
            records={currentClassRecords}
            onSelectGroup={(g) => handleNavigateTab(`group_${g}`)}
            onOpenRules={handleOpenRules}
            onNavigateToWeekRanking={() => handleNavigateTab('class_ranking')}
            onViewStudentProgress={handleViewStudentProgress}
            selectedClass={selectedClass}
            systemConfig={systemConfig}
            onOpenLogin={handleOpenLogin}
          />
        )}

        {activeTab === 'student_progress' && (
          <StudentWeeklyProgressView
            currentWeek={currentWeek}
            students={currentClassStudents}
            records={currentClassRecords}
            initialSelectedStudentId={selectedStudentIdForProgress}
            initialViewMode={studentProgressSubMode}
            onSelectGroup={(g) => handleNavigateTab(`group_${g}`)}
            onOpenRules={handleOpenRules}
            onNavigateToWeekRanking={() => handleNavigateTab('class_ranking')}
            onNavigateToMonthlyRanking={() => handleNavigateTab('monthly_ranking')}
            selectedClass={selectedClass}
            systemConfig={systemConfig}
            onOpenLogin={handleOpenLogin}
          />
        )}

        {activeTab === 'dashboard' && (
          <DashboardView
            currentWeek={currentWeek}
            setCurrentWeek={setCurrentWeek}
            students={currentClassStudents}
            records={currentClassRecords}
            rules={currentClassRules}
            onSelectGroup={(g) => handleNavigateTab(`group_${g}`)}
            onOpenRules={handleOpenRules}
            onOpenRulesManagement={() => setIsRulesManagementOpen(true)}
            onOpenStudentManagement={() => setIsStudentManagementOpen(true)}
            onOpenCreateNotif={() => {
              if (!currentUser) {
                handleOpenLogin('Vui lòng đăng nhập với tài khoản Quản lý để phát thông báo cho lớp.');
              } else {
                setIsCreateNotifOpen(true);
              }
            }}
            weekLocks={weekLocks}
            onOpenWeekLockModal={handleOpenWeekLockModal}
            onNavigateToMonthlyRanking={() => handleNavigateTab('monthly_ranking')}
            onViewStudentProgress={handleViewStudentProgress}
            systemConfig={systemConfig}
            onOpenSystemSettings={() => setIsSystemSettingsOpen(true)}
            onOpenSecurityCenter={handleOpenSecurityCenter}
            onOpenPresentation={() => handleNavigateTab('presentation_control')}
            selectedClassId={selectedClassId}
            selectedClass={selectedClass}
          />
        )}

        {activeTab === 'presentation_control' && (
          isTeacherOrAdmin ? (
            <PresentationControlView
              currentWeek={currentWeek}
              setCurrentWeek={setCurrentWeek}
              selectedClassId={selectedClassId}
              setSelectedClassId={setSelectedClassId}
              students={currentClassStudents}
              records={currentClassRecords}
              rules={currentClassRules}
              systemConfig={systemConfig}
              selectedClass={selectedClass}
              weekLocks={weekLocks}
              onBackToDashboard={() => handleNavigateTab('dashboard')}
            />
          ) : (
            <div className="bg-white dark:bg-slate-900 rounded-3xl p-8 border border-slate-200 dark:border-slate-800 text-center max-w-lg mx-auto my-12 space-y-4 shadow-xl">
              <div className="w-16 h-16 rounded-3xl bg-rose-100 dark:bg-rose-950/80 text-rose-600 dark:text-rose-400 flex items-center justify-center mx-auto shadow-inner">
                <Lock className="w-8 h-8" />
              </div>
              <h2 className="text-xl font-black text-slate-900 dark:text-white">Quyền Truy Cập Bị Giới Hạn</h2>
              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                Chế độ <b>Trình Chiếu Điểm Sinh Hoạt Lớp (Extend)</b> chỉ dành riêng cho <b>Ban Quản Trị (Admin) &amp; Giáo Viên Chủ Nhiệm (GVCN)</b>.
              </p>
              <div className="pt-2">
                <button
                  onClick={() => handleOpenLogin('Vui lòng đăng nhập bằng tài khoản Admin hoặc GVCN để sử dụng Chế độ Trình chiếu điểm.')}
                  className="px-5 py-2.5 rounded-2xl bg-blue-600 hover:bg-blue-700 text-white font-black text-xs transition shadow-md cursor-pointer"
                >
                  Đăng nhập tài khoản GVCN / Admin
                </button>
              </div>
            </div>
          )
        )}

        {activeTab === 'export_results' && (
          isTeacherOrAdmin ? (
            <ExportStudioView
              currentWeek={currentWeek}
              students={currentClassStudents}
              records={currentClassRecords}
              systemConfig={systemConfig}
              selectedClass={selectedClass}
            />
          ) : (
            <div className="bg-white dark:bg-slate-900 rounded-3xl p-8 border border-slate-200 dark:border-slate-800 text-center max-w-lg mx-auto my-12 space-y-4 shadow-xl">
              <div className="w-16 h-16 rounded-3xl bg-rose-100 dark:bg-rose-950/80 text-rose-600 dark:text-rose-400 flex items-center justify-center mx-auto shadow-inner">
                <Lock className="w-8 h-8" />
              </div>
              <h2 className="text-xl font-black text-slate-900 dark:text-white">Quyền Truy Cập Bị Giới Hạn</h2>
              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                Mục <b>Trung Tâm Báo Cáo, In Ấn &amp; Poster (Mục 4)</b> được phân quyền dành riêng cho <b>Ban Quản Trị (Admin) &amp; Giáo Viên Chủ Nhiệm (GVCN)</b>.
              </p>
              <div className="pt-2">
                <button
                  onClick={() => handleOpenLogin('Vui lòng đăng nhập bằng tài khoản Admin hoặc GVCN để truy cập Mục 4.')}
                  className="px-5 py-2.5 rounded-2xl bg-blue-600 hover:bg-blue-700 text-white font-black text-xs transition shadow-md cursor-pointer"
                >
                  Đăng nhập tài khoản GVCN / Admin
                </button>
              </div>
            </div>
          )
        )}

        {activeTab === 'mailbox' && (
          <MailboxView
            currentWeek={currentWeek}
            students={currentClassStudents}
            records={currentClassRecords}
            onNavigateToGroup={(g, week) => {
              if (week) setCurrentWeek(week);
              handleNavigateTab(`group_${g}`);
            }}
            onOpenLogin={handleOpenLogin}
            weekLocks={weekLocks}
            selectedClassId={selectedClassId}
            selectedClass={selectedClass}
            systemConfig={systemConfig}
            supplementalRequests={supplementalRequests}
            initialSubTab={mailboxSubTab}
            preloadedReports={scoreReports}
            preloadedSuggestions={featureSuggestions}
          />
        )}

        {activeTab === 'parent_submissions' && (
          <ParentSubmissionDeskView
            students={currentClassStudents}
            requirements={parentDocRequirements}
            submissions={parentSubmissions.filter((s) => (s.classId || '8A1') === selectedClassId)}
            onOpenLogin={handleOpenLogin}
            selectedClassId={selectedClassId}
            selectedClass={selectedClass}
          />
        )}

        {activeTab === 'student_confessions' && (
          <StudentConfessionsView
            students={currentClassStudents}
            confessions={studentConfessions.filter((c) => (c.classId || '8A1') === selectedClassId)}
            selectedClassId={selectedClassId}
            selectedClass={selectedClass}
            systemConfig={systemConfig}
          />
        )}
          </main>

          {/* AI Assistant Floating Button (desktop only, mobile uses top bar button) */}
          <AiAssistantFab
            isOpen={isAiAssistantOpen}
            onOpen={() => setIsAiAssistantOpen(true)}
          />
        </>
      )}

      {/* Global Modals (Unified across Mobile and Desktop viewports) */}
      </div>
      <IdleTimeoutModal
        idleTimeoutMinutes={systemConfig.idleTimeoutMinutes ?? 20}
        paused={isForcedPasswordGate}
        onIdleLoggedOut={() => handleOpenLogin()}
      />
      <LoginModal
        isOpen={isLoginOpen && !isForcedPasswordGate}
        onClose={handleCloseLogin}
        promptMessage={loginPromptMessage}
        selectedClassId={selectedClassId}
      />
      <ChangePasswordModal
        isOpen={isPasswordModalOpen || isForcedPasswordGate}
        forcedMode={isForcedPasswordGate}
        onClose={handleCloseChangePassword}
      />
      <RulesHandbookModal
        isOpen={isRulesModalOpen}
        onClose={handleCloseRules}
        rules={currentClassRules}
        onOpenEditRules={() => setIsRulesManagementOpen(true)}
        classId={selectedClassId}
        schoolPenaltyMultiplier={systemConfig.schoolPenaltyMultiplier}
      />
      <RulesManagementModal
        isOpen={isRulesManagementOpen}
        onClose={() => setIsRulesManagementOpen(false)}
        rules={currentClassRules}
        classId={selectedClassId}
        schoolPenaltyMultiplier={systemConfig.schoolPenaltyMultiplier}
      />
      <StudentManagementModal
        isOpen={isStudentManagementOpen}
        onClose={() => setIsStudentManagementOpen(false)}
        students={currentClassStudents}
        selectedClassId={selectedClassId}
        selectedClass={selectedClass}
      />
      <NotificationCenterModal
        isOpen={isNotifsCenterOpen}
        onClose={handleCloseNotifications}
        notifications={notifications}
        selectedClassId={selectedClassId}
        onOpenCreate={() => setIsCreateNotifOpen(true)}
        onNavigateToGroup={(g) => handleNavigateTab(`group_${g}`)}
        onNavigateToMailbox={(subTab) => {
          if (subTab) setMailboxSubTab(subTab);
          handleNavigateTab('mailbox');
          handleCloseNotifications();
        }}
      />
      {(authLoading || dataLoading) && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-16 left-1/2 -translate-x-1/2 z-40 pointer-events-none flex items-center gap-2 rounded-xl bg-white/95 dark:bg-slate-900/95 backdrop-blur-md text-slate-700 dark:text-slate-200 px-3.5 py-2 text-xs font-semibold shadow-md border border-slate-200/80 dark:border-slate-700/80"
        >
          <Loader2 className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 animate-spin shrink-0" />
          <span>Đang tải dữ liệu song song từ hệ thống...</span>
        </div>
      )}
      <OfflineIndicator />
      <CreateNotificationModal
        isOpen={isCreateNotifOpen}
        onClose={() => setIsCreateNotifOpen(false)}
        selectedClassId={selectedClassId}
      />
      <WeekLockSettingsModal
        isOpen={isWeekLockModalOpen}
        onClose={handleCloseWeekLockModal}
        currentWeek={currentWeek}
        weekLocks={weekLocks}
        selectedClassId={selectedClassId}
        onSelectClass={setSelectedClassId}
      />
      <CityScienceContestModal
        isOpen={isCityContestOpen}
        onClose={() => setIsCityContestOpen(false)}
      />
      <SystemSettingsModal
        isOpen={isSystemSettingsOpen}
        onClose={() => setIsSystemSettingsOpen(false)}
        systemConfig={systemConfig}
        selectedClassId={selectedClassId}
        onSelectClass={setSelectedClassId}
      />
      <SecurityCenterModal
        isOpen={isSecurityCenterOpen && isTeacherOrAdmin}
        onClose={() => setIsSecurityCenterOpen(false)}
        systemConfig={systemConfig}
        selectedClassId={selectedClassId}
      />
      <AiAssistantModal
        isOpen={isAiAssistantOpen}
        onClose={() => setIsAiAssistantOpen(false)}
        currentWeek={currentWeek}
        selectedClassId={selectedClassId}
        students={students}
        records={records}
        rules={currentClassRules}
        systemConfig={systemConfig}
        selectedClass={selectedClass}
        onOpenLogin={handleOpenLogin}
      />
    </div>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <MainContent />
      </AuthProvider>
    </ThemeProvider>
  );
}

