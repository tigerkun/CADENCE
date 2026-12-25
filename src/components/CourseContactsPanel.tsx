import React, { useMemo, useState } from 'react';
import { Clock, Edit3, Mail, MapPin, Phone, Plus, Save, Trash2, Users } from 'lucide-react';
import { useCadence } from '../services/store';
import { buildMapsUrl, dayOfWeekForLocalDate, getLocalDateParts } from '../lib/dates';
import {
  DEFAULT_COURSE_EMAIL_SUBJECT_TEMPLATE,
  buildCourseMailtoUrl,
  formatOfficeHourSlot,
  getOfficeHoursForDay,
} from '../lib/courseContacts';
import { courseDisplayNameWithCode } from '../lib/courseLabels';
import type { Course, CourseOfficeHour } from '../types/cadence';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export const CourseContactsPanel: React.FC = () => {
  const { profile, courses, updateCourseContact } = useCadence();
  const tz = profile.timeZone || 'Asia/Kolkata';
  const todayDow = useMemo(
    () => dayOfWeekForLocalDate(getLocalDateParts(new Date(), tz).dateLocal),
    [tz]
  );

  const [editingId, setEditingId] = useState<string | null>(null);
  const [profName, setProfName] = useState('');
  const [profEmail, setProfEmail] = useState('');
  const [profPhone, setProfPhone] = useState('');
  const [subjectTemplate, setSubjectTemplate] = useState(DEFAULT_COURSE_EMAIL_SUBJECT_TEMPLATE);
  const [officeHours, setOfficeHours] = useState<CourseOfficeHour[]>([]);

  const [newOhDay, setNewOhDay] = useState(1);
  const [newOhStart, setNewOhStart] = useState('15:00');
  const [newOhEnd, setNewOhEnd] = useState('16:00');
  const [newOhRoom, setNewOhRoom] = useState('');

  const startEdit = (course: Course) => {
    setEditingId(course.id);
    setProfName(course.professor || '');
    setProfEmail(course.professorEmail || '');
    setProfPhone(course.professorPhone || '');
    setSubjectTemplate(course.emailSubjectTemplate || DEFAULT_COURSE_EMAIL_SUBJECT_TEMPLATE);
    setOfficeHours(course.officeHours ? [...course.officeHours] : []);
  };

  const handleAddOfficeHour = () => {
    setOfficeHours((prev) => [
      ...prev,
      {
        dayOfWeek: newOhDay,
        startLocal: newOhStart,
        endLocal: newOhEnd,
        room: newOhRoom.trim() || undefined,
      },
    ]);
    setNewOhRoom('');
  };

  const handleSave = async (courseId: string) => {
    await updateCourseContact({
      courseId,
      professor: profName,
      professorEmail: profEmail,
      professorPhone: profPhone,
      emailSubjectTemplate: subjectTemplate,
      officeHours,
    });
    setEditingId(null);
  };

  if (courses.length === 0) {
    return (
      <div
        data-testid="course-contacts-panel"
        className="rounded-2xl border border-dashed border-zinc-300 dark:border-zinc-700 p-6 text-center space-y-2"
      >
        <Users className="w-7 h-7 mx-auto text-zinc-400" />
        <h3 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
          No Courses Added Yet
        </h3>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          Add courses in Timetable to store professor emails, office hours, room Maps links, and 1-tap email templates.
        </p>
      </div>
    );
  }

  return (
    <div data-testid="course-contacts-panel" className="space-y-3">
      {courses.map((course) => {
        const isEditing = editingId === course.id;
        const mailto = buildCourseMailtoUrl(course);
        const todaySlots = getOfficeHoursForDay(course, todayDow);
        const allSlots = course.officeHours ?? [];

        return (
          <div
            key={course.id}
            data-testid="course-contact-card"
            className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 space-y-3"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-bold text-zinc-900 dark:text-zinc-100">
                    {courseDisplayNameWithCode(course)}
                  </span>
                  {todaySlots.length > 0 && (
                    <span
                      data-testid="office-hours-today-chip"
                      className="px-2 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-200"
                    >
                      Office hours today
                    </span>
                  )}
                </div>
                <div className="text-sm text-zinc-700 dark:text-zinc-300 mt-0.5">
                  {course.professor || 'Professor not set'}
                </div>
                {course.professorEmail && (
                  <div className="text-xs text-zinc-600 dark:text-zinc-400 break-all">
                    {course.professorEmail}
                  </div>
                )}
                {course.professorPhone && (
                  <div className="text-xs text-zinc-600 dark:text-zinc-400">
                    {course.professorPhone}
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => (isEditing ? setEditingId(null) : startEdit(course))}
                data-testid="course-contact-edit-btn"
                className="min-h-[44px] px-3 rounded-xl border border-zinc-300 dark:border-zinc-700 text-xs font-semibold text-zinc-800 dark:text-zinc-200 inline-flex items-center gap-1 shrink-0"
              >
                <Edit3 className="w-3.5 h-3.5" />
                {isEditing ? 'Cancel' : 'Edit'}
              </button>
            </div>

            {!isEditing && (
              <>
                {allSlots.length > 0 ? (
                  <div className="space-y-1.5">
                    {allSlots.map((slot, idx) => {
                      const mapsUrl = slot.room
                        ? buildMapsUrl(slot.room, { campusPrefix: profile.campusMapsPrefix })
                        : null;
                      return (
                        <div
                          key={`${slot.dayOfWeek}_${slot.startLocal}_${idx}`}
                          className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-700 dark:text-zinc-300 bg-zinc-50 dark:bg-zinc-950 rounded-xl px-3 py-2"
                        >
                          <span className="inline-flex items-center gap-1.5">
                            <Clock className="w-3.5 h-3.5 text-zinc-500" />
                            {formatOfficeHourSlot(slot)}
                          </span>
                          {mapsUrl && (
                            <a
                              href={mapsUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              data-testid="office-room-maps-link"
                              className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400 font-semibold min-h-[44px] px-2"
                            >
                              <MapPin className="w-3.5 h-3.5" />
                              Open in Maps
                            </a>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    No office hours saved yet. Tap Edit to add professor email and office hours.
                  </p>
                )}

                <div className="flex flex-wrap gap-2 pt-1">
                  {mailto && (
                    <a
                      href={mailto}
                      data-testid="course-mailto-link"
                      className="min-h-[44px] px-3.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      <Mail className="w-4 h-4" />
                      Email Professor
                    </a>
                  )}
                  {course.professorPhone && (
                    <a
                      href={`tel:${course.professorPhone.replace(/[^+\d]/g, '')}`}
                      className="min-h-[44px] px-3.5 rounded-xl border border-zinc-300 dark:border-zinc-700 text-zinc-800 dark:text-zinc-200 text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      <Phone className="w-4 h-4" />
                      Call
                    </a>
                  )}
                </div>
              </>
            )}

            {isEditing && (
              <div className="space-y-3 pt-2 border-t border-zinc-200 dark:border-zinc-800">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={profName}
                    onChange={(e) => setProfName(e.target.value)}
                    placeholder="Professor name"
                    data-testid="contact-prof-name"
                    className="min-h-[44px] px-3 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[16px] text-zinc-900 dark:text-zinc-100"
                  />
                  <input
                    type="email"
                    value={profEmail}
                    onChange={(e) => setProfEmail(e.target.value)}
                    placeholder="professor@college.edu"
                    data-testid="contact-prof-email"
                    className="min-h-[44px] px-3 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[16px] text-zinc-900 dark:text-zinc-100"
                  />
                  <input
                    type="tel"
                    value={profPhone}
                    onChange={(e) => setProfPhone(e.target.value)}
                    placeholder="Optional phone"
                    className="min-h-[44px] px-3 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[16px] text-zinc-900 dark:text-zinc-100"
                  />
                  <input
                    type="text"
                    value={subjectTemplate}
                    onChange={(e) => setSubjectTemplate(e.target.value)}
                    placeholder="Subject template e.g. [CODE] Question"
                    data-testid="contact-subject-template"
                    className="min-h-[44px] px-3 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[16px] text-zinc-900 dark:text-zinc-100"
                  />
                </div>

                <div className="space-y-2">
                  <div className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                    Office Hours
                  </div>
                  {officeHours.map((oh, idx) => (
                    <div
                      key={`${oh.dayOfWeek}_${oh.startLocal}_${idx}`}
                      className="flex items-center justify-between gap-2 text-xs bg-zinc-50 dark:bg-zinc-950 rounded-xl px-3 py-2"
                    >
                      <span>{formatOfficeHourSlot(oh)}</span>
                      <button
                        type="button"
                        onClick={() => setOfficeHours((prev) => prev.filter((_, i) => i !== idx))}
                        aria-label="Remove office hour"
                        className="min-h-[44px] min-w-[44px] flex items-center justify-center text-rose-600"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <select
                      value={newOhDay}
                      onChange={(e) => setNewOhDay(Number(e.target.value))}
                      aria-label="Office hour weekday"
                      className="min-h-[44px] px-2 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[16px]"
                    >
                      {DAYS.map((d, idx) => (
                        <option key={d} value={idx}>{d}</option>
                      ))}
                    </select>
                    <input
                      type="time"
                      value={newOhStart}
                      onChange={(e) => setNewOhStart(e.target.value)}
                      aria-label="Start time"
                      className="min-h-[44px] px-2 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[16px]"
                    />
                    <input
                      type="time"
                      value={newOhEnd}
                      onChange={(e) => setNewOhEnd(e.target.value)}
                      aria-label="End time"
                      className="min-h-[44px] px-2 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[16px]"
                    />
                    <input
                      type="text"
                      value={newOhRoom}
                      onChange={(e) => setNewOhRoom(e.target.value)}
                      placeholder="Office room"
                      data-testid="contact-oh-room"
                      className="min-h-[44px] px-2 rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-[16px]"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleAddOfficeHour}
                    data-testid="contact-add-oh-btn"
                    className="min-h-[44px] px-3 rounded-xl border border-zinc-300 dark:border-zinc-700 text-xs font-semibold inline-flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add Office Hour Slot
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => void handleSave(course.id)}
                  data-testid="contact-save-btn"
                  className="min-h-[44px] px-4 rounded-xl bg-emerald-600 text-white text-sm font-semibold inline-flex items-center gap-1.5"
                >
                  <Save className="w-4 h-4" />
                  Save Contact
                </button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};

export default CourseContactsPanel;
