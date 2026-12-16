import { jest } from '@jest/globals';
import { calendarPlugin } from '../../plugins/calendar/plugin.js';

let handle;
beforeEach(() => {
  document.body.innerHTML = '<div id="topbar"></div>';
  handle = calendarPlugin.init('notes');
});
afterEach(() => {
  handle?.destroy();
  jest.useRealTimers();
  document.body.innerHTML = '';
});

const $ = (s) => document.querySelector(s);
const title = () => $('.cal-title').textContent;
const monthTitle = (y, m) => new Date(y, m).toLocaleString('default', { month: 'long', year: 'numeric' });
const mouse = (type, init = {}) => new MouseEvent(type, { bubbles: true, ...init });

test('mounts widget and toggle into the topbar', () => {
  expect($('#cal-widget').getAttribute('role')).toBe('dialog');
  expect($('#topbar #cal-toggle')).not.toBeNull();
  const n = new Date();
  expect(title()).toBe(monthTitle(n.getFullYear(), n.getMonth()));
  expect(document.querySelectorAll('.cal-day-head')).toHaveLength(7);
  expect(document.querySelectorAll('.cal-cell:not(.empty)')).toHaveLength(
    new Date(n.getFullYear(), n.getMonth() + 1, 0).getDate(),
  );
  expect(document.querySelectorAll('.cal-cell.today')).toHaveLength(1);
});

test('toggle button falls back to header then body', () => {
  handle.destroy();
  document.body.innerHTML = '<header></header>';
  handle = calendarPlugin.init('n');
  expect($('header #cal-toggle')).not.toBeNull();
  handle.destroy();
  document.body.innerHTML = '';
  handle = calendarPlugin.init('n');
  expect($('#cal-toggle').parentElement).toBe(document.body);
});

test('prev/next navigate across year boundaries and Today resets', () => {
  jest.useFakeTimers().setSystemTime(new Date(2025, 0, 15));
  handle.destroy();
  handle = calendarPlugin.init('n');
  expect(title()).toBe(monthTitle(2025, 0));
  $('[aria-label="Previous month"]').click();
  expect(title()).toBe(monthTitle(2024, 11));
  expect($('.cal-cell.today')).toBeNull();
  $('[aria-label="Next month"]').click();
  $('[aria-label="Next month"]').click();
  expect(title()).toBe(monthTitle(2025, 1));
  for (let i = 0; i < 11; i++) $('[aria-label="Next month"]').click();
  expect(title()).toBe(monthTitle(2026, 0));
  $('.cal-today').click();
  expect(title()).toBe(monthTitle(2025, 0));
  expect($('.cal-cell.today').textContent).toBe('15');
});

test('prev within a year keeps the year', () => {
  jest.useFakeTimers().setSystemTime(new Date(2025, 5, 10));
  handle.destroy();
  handle = calendarPlugin.init('n');
  $('[aria-label="Previous month"]').click();
  expect(title()).toBe(monthTitle(2025, 4));
});

test('close hides and toggle shows again', () => {
  $('.cal-close').click();
  expect($('#cal-widget').hidden).toBe(true);
  $('#cal-toggle').click();
  expect($('#cal-widget').hidden).toBe(false);
  $('#cal-toggle').click();
  expect($('#cal-widget').hidden).toBe(true);
});

test('dragging the header moves the widget and stops on mouseup', () => {
  $('.cal-header').dispatchEvent(mouse('mousedown', { clientX: 10, clientY: 10 }));
  document.dispatchEvent(mouse('mousemove', { clientX: 110, clientY: 60 }));
  const w = $('#cal-widget');
  // pointer offset inside the widget (10,10) is preserved while dragging
  expect(w.style.left).toBe('100px');
  expect(w.style.top).toBe('50px');
  document.dispatchEvent(mouse('mouseup'));
  document.dispatchEvent(mouse('mousemove', { clientX: 500, clientY: 500 }));
  expect(w.style.left).toBe('100px');
});

test('mousedown on the title drags, on a button does not', () => {
  $('.cal-title').dispatchEvent(mouse('mousedown', { clientX: 5, clientY: 5 }));
  document.dispatchEvent(mouse('mousemove', { clientX: 20, clientY: 30 }));
  expect($('#cal-widget').style.left).toBe('15px');
  document.dispatchEvent(mouse('mouseup'));
  const w = $('#cal-widget');
  w.style.left = '';
  $('.cal-close').dispatchEvent(mouse('mousedown'));
  document.dispatchEvent(mouse('mousemove', { clientX: 90, clientY: 90 }));
  expect(w.style.left).toBe('');
});

test('destroy removes widget and toggle', () => {
  handle.destroy();
  expect($('#cal-widget')).toBeNull();
  expect($('#cal-toggle')).toBeNull();
});
