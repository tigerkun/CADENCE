import {
  DEFAULT_CALENDAR_LAYER_PREFS,
  DEFAULT_GYM_EQUIPMENT,
  SCHEMA_VERSION,
  type AcademicEvent,
  type AcademicTerm,
  type AttendanceLog,
  type Course,
  type DailyMetric,
  type DayOrderOverride,
  type MessMeal,
  type MessSchedule,
  type PaymentItem,
  type RecurringDue,
  type TaskItem,
  type UserProfile,
  type WorkoutLog,
} from '../types/cadence';

export function createDefaultProfile(ownerId: string): UserProfile {
  return {
    ownerId,
    theme: 'system',
    timeZone: 'Asia/Kolkata',
    walkTimeMinutes: 10,
    attendanceMode: 'semester_total',
    attendanceScope: 'per_subject',
    defaultTargetAttendancePct: 75,
    budgetCycleDay: 1,
    monthlyBudget: 8000,
    collegeSenderWhitelist: [
      '@vitbhopal.ac.in',
      'no-reply@classroom.google.com',
      'classroom.google.com',
      '.edu',
      'examcell',
      'placement',
      'dean',
      'prof',
    ],
    whitelistSeedVersion: 2,
    bankAlertEnabled: false,
    notifications: {
      classes: true,
      mess: true,
      homework: true,
      emailDigest: true,
      habitsEveningNudge: false,
      habitsNudgeTimeLocal: '20:00',
      quietHoursStart: '23:00',
      quietHoursEnd: '07:00',
    },
    calendarLayers: { ...DEFAULT_CALENDAR_LAYER_PREFS },
    syncClassesToCalendar: false,
    gymSplitPreset: 'ppl',
    gymEquipment: [...DEFAULT_GYM_EQUIPMENT],
    weightUnit: 'kg',
    defaultRestSeconds: 90,
    recoverySuggestionsEnabled: true,
    wakeLockEnabled: true,
    screenTimeGoalMinutes: 240,
    emailDigestDays: 30,
    emailIncludeUpdates: true,
    emailIncludePromotions: false,
    emailIncludeSocial: false,
    emailIncludeSent: false,
    emailAutoRefresh: true,
    bankSenderWhitelist: [
      'alerts@hdfcbank.net',
      'alerts@sbi.co.in',
      'alerts@icicibank.com',
      'alerts@axisbank.com',
      'alerts@kotak.com',
      'noreply@phonepe.com',
      'noreply@paytm.com',
      'googlepay-noreply@google.com',
    ],
    categoryBudgets: {},
    merchantCategoryMemory: {},
    messDietaryFilter: 'all',
    messFavoriteDishes: ['Paneer', 'Masala Dosa', 'Dal Makhani'],
    campusMapsPrefix: '',
    onboardingCompleted: false,
    schemaVersion: SCHEMA_VERSION,
    updatedAtUtc: new Date().toISOString(),
  };
}

export function createDefaultAcademicTerm(ownerId: string, now: Date = new Date()): AcademicTerm {
  const year = now.getFullYear();
  const start = `${year}-08-01`;
  const end = `${year}-12-18`;
  return {
    ownerId,
    semesterStartDate: start,
    semesterEndDate: end,
    schemaVersion: SCHEMA_VERSION,
    updatedAtUtc: now.toISOString(),
  };
}

function buildDayMeals(breakfast: string[], lunch: string[], snacks: string[], dinner: string[]): MessMeal[] {
  return [
    { type: 'Breakfast', startLocal: '07:30', endLocal: '08:45', items: breakfast, proteinGrams: 18, reminderEnabled: true, reminderMinutesBefore: 15 },
    { type: 'Lunch', startLocal: '12:30', endLocal: '14:15', items: lunch, proteinGrams: 26, reminderEnabled: true, reminderMinutesBefore: 15 },
    { type: 'Snacks', startLocal: '17:00', endLocal: '17:45', items: snacks, proteinGrams: 10, reminderEnabled: false, reminderMinutesBefore: 10 },
    { type: 'Dinner', startLocal: '20:00', endLocal: '21:45', items: dinner, proteinGrams: 24, reminderEnabled: true, reminderMinutesBefore: 15 },
  ];
}

export function createSampleMessSchedule(ownerId: string): MessSchedule {
  const days: Record<string, MessMeal[]> = {
    w0_d1: buildDayMeals(['Poha', 'Boiled Eggs', 'Sprouts', 'Tea/Milk'], ['Dal Tadka', 'Paneer Butter Masala', 'Jeera Rice', 'Roti', 'Curd'], ['Samosa', 'Masala Chai'], ['Chole', 'Aloo Gobhi', 'Roti', 'Rice']),
    w0_d2: buildDayMeals(['Aloo Paratha', 'Curd', 'Banana', 'Coffee'], ['Rajma', 'Bhindi Fry', 'Steamed Rice', 'Roti', 'Salad'], ['Bread Pakora', 'Tea'], ['Mix Dal', 'Egg Curry / Kadhai Paneer', 'Roti', 'Rice']),
    w0_d3: buildDayMeals(['Idli Sambar', 'Coconut Chutney', 'Omelette', 'Milk'], ['Kadhi Pakora', 'Aloo Jeera', 'Rice', 'Roti', 'Papad'], ['Veg Cutlet', 'Cold Coffee'], ['Dal Makhani', 'Chicken / Shahi Paneer', 'Naan', 'Rice']),
    w0_d4: buildDayMeals(['Masala Dosa', 'Sambar', 'Boiled Eggs', 'Tea'], ['Chana Dal', 'Cabbage Matar', 'Rice', 'Roti', 'Raita'], ['Bhel Puri', 'Chai'], ['Tadka Dal', 'Soya Chunks Curry', 'Roti', 'Rice']),
    w0_d5: buildDayMeals(['Chole Bhature', 'Fruits', 'Milk'], ['Sambhar', 'Veg Pulao', 'Aloo Dum', 'Curd'], ['Maggi / Pasta', 'Tea'], ['Moong Dal', 'Palak Paneer', 'Roti', 'Rice']),
    w0_d6: buildDayMeals(['Upma', 'Boiled Eggs', 'Bread Butter', 'Coffee'], ['Khichdi', 'Aloo Chokha', 'Curd', 'Papad'], ['Pav Bhaji', 'Lemonade'], ['Dal Fry', 'Malai Kofta', 'Roti', 'Pulao']),
    w0_d0: buildDayMeals(['Stuffed Paratha', 'Boiled Eggs', 'Jalebi', 'Tea'], ['Veg Biryani / Chicken Biryani', 'Boondi Raita', 'Salan'], ['Banana Shake', 'Biscuits'], ['Light Dal', 'Paneer Bhurji', 'Roti', 'Gulab Jamun']),
    // Week 2 rotation (W4)
    w1_d1: buildDayMeals(['Vermicelli Upma', 'Boiled Eggs', 'Milk'], ['Arhar Dal', 'Matar Paneer', 'Rice', 'Roti'], ['Aloo Tikki', 'Tea'], ['Rajma Masala', 'Lauki Sabzi', 'Roti', 'Rice']),
    w1_d2: buildDayMeals(['Puri Bhaji', 'Sprouts', 'Coffee'], ['Masoor Dal', 'Baingan Bharta', 'Rice', 'Roti'], ['Veg Sandwich', 'Chai'], ['Dal Tadka', 'Egg Bhurji / Paneer Do Pyaza', 'Roti']),
    w1_d3: buildDayMeals(['Uttapam', 'Sambar', 'Omelette', 'Milk'], ['Black Chana', 'Aloo Palak', 'Rice', 'Roti'], ['Kachori', 'Tea'], ['Dal Makhani', 'Butter Chicken / Paneer Tikka', 'Roti']),
    w1_d4: buildDayMeals(['Oats & Cornflakes', 'Poha', 'Eggs', 'Tea'], ['Sambhar', 'Lemon Rice', 'Bhindi', 'Curd'], ['French Fries', 'Chai'], ['Mix Dal', 'Mushroom Matar', 'Roti', 'Rice']),
    w1_d5: buildDayMeals(['Paneer Paratha', 'Curd', 'Banana'], ['Chole', 'Jeera Rice', 'Boondi Raita', 'Roti'], ['Spring Roll', 'Tea'], ['Yellow Dal', 'Aloo Beans', 'Roti', 'Rice']),
    w1_d6: buildDayMeals(['Bread Omelette', 'Daliya', 'Milk'], ['Dal Khichdi', 'Mix Veg', 'Curd'], ['Dahi Vada', 'Chai'], ['Panchmel Dal', 'Kadhai Paneer', 'Roti', 'Pulao']),
    w1_d0: buildDayMeals(['Masala Dosa', 'Boiled Eggs', 'Coffee'], ['Hyderabadi Biryani', 'Mirchi Ka Salan', 'Raita'], ['Cold Coffee', 'Cookies'], ['Dal Fry', 'Shahi Paneer', 'Roti', 'Ice Cream']),
  };

  return {
    ownerId,
    cycleWeeks: 2,
    cycleStartDate: '2026-08-03',
    offDates: [],
    days,
    isSample: true,
    schemaVersion: SCHEMA_VERSION,
    updatedAtUtc: new Date().toISOString(),
  };
}

/**
 * L10: Every sample row carries `isSample: true`, is never written to Calendar,
 * and can be cleared with a single tap.
 */
export function createSampleCampusData(ownerId: string, now: Date = new Date()): {
  courses: Course[];
  attendanceLogs: AttendanceLog[];
  tasks: TaskItem[];
  academicEvents: AcademicEvent[];
  dayOrderOverrides: DayOrderOverride[];
  workoutLogs: WorkoutLog[];
  payments: PaymentItem[];
  recurringDues: RecurringDue[];
  dailyMetrics: DailyMetric[];
  messSchedule: MessSchedule;
} {
  const nowIso = now.toISOString();
  const inHours = (h: number) => new Date(now.getTime() + h * 3600 * 1000).toISOString();
  const daysAgoIso = (d: number) => new Date(now.getTime() - d * 86400 * 1000).toISOString();
  const inDaysDate = (d: number) => new Date(now.getTime() + d * 86400 * 1000).toISOString().slice(0, 10);
  const todayStr = now.toISOString().slice(0, 10);

  const courses: Course[] = [
    {
      ownerId,
      id: 'course_cs301',
      code: 'CS301',
      name: 'Design & Analysis of Algorithms',
      professor: 'Prof. Arvind Rao',
      professorEmail: 'arvind.rao@college.edu',
      location: 'Lecture Hall LH-204',
      mapsQuery: 'Lecture Hall LH-204 Campus',
      color: '#0F766E',
      targetAttendancePct: 75,
      scheduleBlocksById: {
        blk_cs301_mon: { blockId: 'blk_cs301_mon', dayOfWeek: 1, startLocal: '09:00', endLocal: '10:00' },
        blk_cs301_wed: { blockId: 'blk_cs301_wed', dayOfWeek: 3, startLocal: '09:00', endLocal: '10:00' },
        blk_cs301_fri: { blockId: 'blk_cs301_fri', dayOfWeek: 5, startLocal: '09:00', endLocal: '10:00' },
        blk_cs301_sun: { blockId: 'blk_cs301_sun', dayOfWeek: 0, startLocal: '09:00', endLocal: '10:00' },
      },
      isSample: true,
      schemaVersion: SCHEMA_VERSION,
      updatedAtUtc: nowIso,
    },
    {
      ownerId,
      id: 'course_cs304',
      code: 'CS304',
      name: 'Database Management Systems',
      professor: 'Dr. Meera Nair',
      professorEmail: 'meera.nair@college.edu',
      location: 'Lab Block B2',
      mapsQuery: 'Computer Lab Block B2 Campus',
      color: '#0D9488',
      targetAttendancePct: 75,
      scheduleBlocksById: {
        blk_cs304_mon: { blockId: 'blk_cs304_mon', dayOfWeek: 1, startLocal: '14:30', endLocal: '16:00' },
        blk_cs304_thu: { blockId: 'blk_cs304_thu', dayOfWeek: 4, startLocal: '11:00', endLocal: '12:00' },
        blk_cs304_sun: { blockId: 'blk_cs304_sun', dayOfWeek: 0, startLocal: '14:30', endLocal: '16:00' },
      },
      isSample: true,
      schemaVersion: SCHEMA_VERSION,
      updatedAtUtc: nowIso,
    },
    {
      ownerId,
      id: 'course_cs308',
      code: 'CS308',
      name: 'Operating Systems',
      professor: 'Prof. Vikram Menon',
      professorEmail: 'vikram.menon@college.edu',
      location: 'Main Academic Block A-102',
      mapsQuery: 'Academic Block A-102 Campus',
      color: '#7C3AED',
      targetAttendancePct: 75,
      scheduleBlocksById: {
        blk_cs308_tue: { blockId: 'blk_cs308_tue', dayOfWeek: 2, startLocal: '10:00', endLocal: '11:00' },
        blk_cs308_thu: { blockId: 'blk_cs308_thu', dayOfWeek: 4, startLocal: '14:30', endLocal: '15:30' },
        blk_cs308_sat: { blockId: 'blk_cs308_sat', dayOfWeek: 6, startLocal: '09:00', endLocal: '10:00' },
      },
      isSample: true,
      schemaVersion: SCHEMA_VERSION,
      updatedAtUtc: nowIso,
    },
    {
      ownerId,
      id: 'course_ec210',
      code: 'EC210',
      name: 'Computer Networks',
      professor: 'Dr. Kavita Iyer',
      professorEmail: 'kavita.iyer@college.edu',
      location: 'ECE Annex 301',
      mapsQuery: 'ECE Annex 301 Campus',
      color: '#EA580C',
      targetAttendancePct: 75,
      scheduleBlocksById: {
        blk_ec210_tue: { blockId: 'blk_ec210_tue', dayOfWeek: 2, startLocal: '14:30', endLocal: '15:30' },
        blk_ec210_wed: { blockId: 'blk_ec210_wed', dayOfWeek: 3, startLocal: '11:00', endLocal: '12:00' },
        blk_ec210_fri: { blockId: 'blk_ec210_fri', dayOfWeek: 5, startLocal: '11:00', endLocal: '12:00' },
      },
      isSample: true,
      schemaVersion: SCHEMA_VERSION,
      updatedAtUtc: nowIso,
    },
  ];

  // Seed realistic prior attendance logs so the skip calculator renders real numbers right away
  const attendanceLogs: AttendanceLog[] = [
    { ownerId, id: 'course_cs301_blk_cs301_mon_2026-11-02', courseId: 'course_cs301', blockId: 'blk_cs301_mon', dateLocal: '2026-11-02', status: 'attended', updatedAtUtc: nowIso, schemaVersion: SCHEMA_VERSION },
    { ownerId, id: 'course_cs301_blk_cs301_wed_2026-11-04', courseId: 'course_cs301', blockId: 'blk_cs301_wed', dateLocal: '2026-11-04', status: 'attended', updatedAtUtc: nowIso, schemaVersion: SCHEMA_VERSION },
    { ownerId, id: 'course_cs301_blk_cs301_fri_2026-11-06', courseId: 'course_cs301', blockId: 'blk_cs301_fri', dateLocal: '2026-11-06', status: 'attended', updatedAtUtc: nowIso, schemaVersion: SCHEMA_VERSION },
    { ownerId, id: 'course_cs301_blk_cs301_mon_2026-11-09', courseId: 'course_cs301', blockId: 'blk_cs301_mon', dateLocal: '2026-11-09', status: 'missed', updatedAtUtc: nowIso, schemaVersion: SCHEMA_VERSION },
    { ownerId, id: 'course_cs301_blk_cs301_wed_2026-11-11', courseId: 'course_cs301', blockId: 'blk_cs301_wed', dateLocal: '2026-11-11', status: 'attended', updatedAtUtc: nowIso, schemaVersion: SCHEMA_VERSION },
    { ownerId, id: 'course_cs304_blk_cs304_mon_2026-11-02', courseId: 'course_cs304', blockId: 'blk_cs304_mon', dateLocal: '2026-11-02', status: 'attended', updatedAtUtc: nowIso, schemaVersion: SCHEMA_VERSION },
    { ownerId, id: 'course_cs304_blk_cs304_thu_2026-11-05', courseId: 'course_cs304', blockId: 'blk_cs304_thu', dateLocal: '2026-11-05', status: 'missed', updatedAtUtc: nowIso, schemaVersion: SCHEMA_VERSION },
    { ownerId, id: 'course_cs304_blk_cs304_mon_2026-11-09', courseId: 'course_cs304', blockId: 'blk_cs304_mon', dateLocal: '2026-11-09', status: 'missed', updatedAtUtc: nowIso, schemaVersion: SCHEMA_VERSION },
    { ownerId, id: 'course_cs304_blk_cs304_thu_2026-11-12', courseId: 'course_cs304', blockId: 'blk_cs304_thu', dateLocal: '2026-11-12', status: 'attended', updatedAtUtc: nowIso, schemaVersion: SCHEMA_VERSION },
  ];

  const tasks: TaskItem[] = [
    {
      ownerId,
      id: 'task_sample_algo_ps4',
      title: 'Problem Set 4: Dynamic Programming & Shortest Paths',
      notes: 'Complete Q1–Q4 and submit PDF with time complexity proofs.',
      source: 'classroom',
      courseId: 'course_cs301',
      subjectLabel: 'CS301 Algorithms',
      dueAtUtc: inHours(6),
      hasDueTime: true,
      weightPct: 15,
      effort: 'high',
      completed: false,
      subtasksById: {
        st_1: { id: 'st_1', title: 'Write DP recurrence for Q1 & Q2', dueAtUtc: inHours(2), done: true },
        st_2: { id: 'st_2', title: 'Implement Dijkstra edge-case check', dueAtUtc: inHours(4), done: false },
      },
      firstSeenAt: nowIso,
      lastSyncedAt: nowIso,
      archived: false,
      updatedAtUtc: nowIso,
      isSample: true,
      schemaVersion: SCHEMA_VERSION,
    },
    {
      ownerId,
      id: 'task_sample_dbms_lab3',
      title: 'DBMS Lab 3: B+ Tree Indexing & SQL Queries',
      notes: 'Include EXPLAIN ANALYZE screenshots in report.',
      source: 'classroom',
      courseId: 'course_cs304',
      subjectLabel: 'CS304 DBMS',
      dueAtUtc: inHours(11),
      hasDueTime: true,
      weightPct: null,
      effort: 'medium',
      completed: false,
      archived: false,
      subtasksById: {},
      firstSeenAt: nowIso,
      lastSyncedAt: nowIso,
      updatedAtUtc: nowIso,
      isSample: true,
      schemaVersion: SCHEMA_VERSION,
    },
    {
      ownerId,
      id: 'task_sample_voice_os',
      title: 'Read Chapter 5 CPU Scheduling & Solve Exercises 5.1–5.4',
      notes: 'Captured after lecture via Voice-to-Task.',
      source: 'voice',
      courseId: 'course_cs308',
      subjectLabel: 'CS308 Operating Systems',
      dueAtUtc: inHours(34),
      hasDueTime: false,
      remindAtUtc: inHours(5),
      weightPct: null,
      effort: 'low',
      completed: false,
      archived: false,
      subtasksById: {},
      transcript: 'Prof Menon asked us to read chapter 5 CPU scheduling and solve exercises 5.1 to 5.4 before Tuesday, remind me tonight at 8.',
      firstSeenAt: nowIso,
      updatedAtUtc: nowIso,
      isSample: true,
      schemaVersion: SCHEMA_VERSION,
    },
    {
      ownerId,
      id: 'task_sample_stale',
      title: 'Optional Seminar Feedback Form',
      source: 'manual',
      courseId: 'course_ec210',
      subjectLabel: 'EC210 Networks',
      dueAtUtc: daysAgoIso(17),
      hasDueTime: false,
      weightPct: 0,
      effort: 'low',
      completed: false,
      archived: false,
      subtasksById: {},
      firstSeenAt: daysAgoIso(18),
      updatedAtUtc: daysAgoIso(18),
      isSample: true,
      schemaVersion: SCHEMA_VERSION,
    },
  ];

  const year = now.getFullYear();
  const academicEvents: AcademicEvent[] = [
    {
      ownerId,
      id: 'ae_sample_exam_cs301',
      type: 'exam',
      title: 'CS301 Algorithms End-Sem',
      startDate: inDaysDate(8),
      endDate: inDaysDate(8),
      allDay: false,
      courseId: 'course_cs301',
      startTimeLocal: '09:30',
      endTimeLocal: '12:30',
      room: 'Examination Hall A',
      mapsQuery: 'Examination Hall A Campus',
      source: 'manual',
      confidence: 'high',
      confirmed: true,
      isSample: true,
      updatedAtUtc: nowIso,
      schemaVersion: SCHEMA_VERSION,
    },
    {
      ownerId,
      id: 'ae_sample_exam_cs304',
      type: 'exam',
      title: 'CS304 DBMS Practical Viva',
      startDate: inDaysDate(5),
      endDate: inDaysDate(5),
      allDay: false,
      courseId: 'course_cs304',
      startTimeLocal: '14:00',
      endTimeLocal: '16:00',
      room: 'Lab Block B2',
      mapsQuery: 'Lab Block B2 Campus',
      source: 'manual',
      confidence: 'high',
      confirmed: true,
      isSample: true,
      updatedAtUtc: nowIso,
      schemaVersion: SCHEMA_VERSION,
    },
    {
      ownerId,
      id: 'ae_sample_exam_week',
      type: 'exam_week',
      title: 'End-Semester Examinations',
      startDate: `${year}-12-07`,
      endDate: `${year}-12-15`,
      allDay: true,
      source: 'manual',
      confidence: 'high',
      confirmed: true,
      isSample: true,
      updatedAtUtc: nowIso,
      schemaVersion: SCHEMA_VERSION,
    },
    {
      ownerId,
      id: 'ae_sample_gandhi_jayanti',
      type: 'holiday',
      title: 'Gandhi Jayanti',
      startDate: `${year}-10-02`,
      endDate: `${year}-10-02`,
      allDay: true,
      source: 'manual',
      confidence: 'high',
      confirmed: true,
      isSample: true,
      updatedAtUtc: nowIso,
      schemaVersion: SCHEMA_VERSION,
    },
    {
      ownerId,
      id: 'ae_sample_diwali_break',
      type: 'break',
      title: 'Diwali Break',
      startDate: `${year}-10-31`,
      endDate: `${year}-11-01`,
      allDay: true,
      source: 'manual',
      confidence: 'high',
      confirmed: true,
      isSample: true,
      updatedAtUtc: nowIso,
      schemaVersion: SCHEMA_VERSION,
    },
  ];

  const dayOrderOverrides: DayOrderOverride[] = [];
  const workoutLogs: WorkoutLog[] = [];

  const payments: PaymentItem[] = [
    { ownerId, id: 'pay_sample_1', amount: 40, currency: 'INR', merchant: 'Nescafe Campus Stall', category: 'Chai & Coffee', paymentMethod: 'UPI', source: 'manual', timestampUtc: nowIso, notes: 'Post-lecture iced coffee', isSample: true, schemaVersion: SCHEMA_VERSION },
    { ownerId, id: 'pay_sample_2', amount: 185, currency: 'INR', merchant: 'Campus Stationery & Print', category: 'Stationery', paymentMethod: 'UPI', source: 'manual', timestampUtc: daysAgoIso(1), notes: 'DBMS lab record binding', isSample: true, schemaVersion: SCHEMA_VERSION },
    { ownerId, id: 'pay_sample_3', amount: 120, currency: 'INR', merchant: 'Hostel Night Canteen', category: 'Canteen', paymentMethod: 'UPI', source: 'manual', timestampUtc: daysAgoIso(2), notes: 'Egg roll + lime soda', isSample: true, schemaVersion: SCHEMA_VERSION },
  ];

  const recurringDues: RecurringDue[] = [
    { ownerId, id: 'due_sample_mess', title: 'Hostel Mess Monthly Fee', amount: 4200, dueDateLocal: `${now.getFullYear()}-12-05`, paid: false, schemaVersion: SCHEMA_VERSION },
    { ownerId, id: 'due_sample_gym', title: 'Campus Gym Membership Renewal', amount: 600, dueDateLocal: `${now.getFullYear()}-12-10`, paid: false, schemaVersion: SCHEMA_VERSION },
  ];

  const dailyMetrics: DailyMetric[] = [
    {
      ownerId,
      dateLocal: todayStr,
      steps: 7420,
      activeCaloriesKcal: 410,
      sleepHours: 7.4,
      restingHeartRateBpm: 58,
      waterLiters: 1.8,
      proteinGrams: 54,
      source: 'manual',
      updatedAtUtc: nowIso,
      schemaVersion: SCHEMA_VERSION,
    },
  ];

  return {
    courses,
    attendanceLogs,
    tasks,
    academicEvents,
    dayOrderOverrides,
    workoutLogs,
    payments,
    recurringDues,
    dailyMetrics,
    messSchedule: createSampleMessSchedule(ownerId),
  };
}
