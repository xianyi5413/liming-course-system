'use strict';

// Course lists share field definitions, formatting, sizing and the outer scroll.
const CourseDetails = (() => {
  function table(rows, { salaryCells = null, feeCells = null, typeCell = null, selection = false, indexOffset = 0, className = '', studentAlignment = 'center' } = {}) {
    const fields = salaryCells
      ? ['teacher_name', 'date', 'weekday', 'time_slot', 'classroom', 'status', 'grade', 'subject', 'course_type', 'student_names', 'notes']
      : ['teacher_name', 'date', 'weekday', 'time_slot', 'classroom', 'course_type', 'status', 'grade', 'subject', 'student_names', 'notes'];
    const labels = { teacher_name: salaryCells ? '老师' : '授课老师', date: '日期', weekday: '星期', time_slot: '时间', classroom: '教室', status: '状态', grade: '年级', subject: '科目', course_type: '类型', student_names: '学生', notes: '备注' };
    const column = field => field === 'student_names' ? `<col data-column-type="full" data-min-width="0" data-alignment="${studentAlignment}">` : field === 'time_slot' ? '<col data-column-type="full" data-min-width="128" data-alignment="center">' : field === 'notes' ? (feeCells ? '<col data-column-type="note" data-max-width="480" data-alignment="left">' : '<col data-column-type="full" data-alignment="left">') : `<col data-column-type="full" data-min-width="0" data-alignment="center">`;
    const cell = (row, field) => {
      if (field === 'course_type' && typeCell) return typeCell(row);
      const value = field === 'weekday' ? escapeHtml(weekdayCn(row.date)) : field === 'status' ? statusBadge(rowStatus(row)) : field === 'grade' ? renderGradeBadge(row.grade) : field === 'subject' ? renderSubjectBadge(row.subject) : field === 'student_names' ? renderStudentSetBadges(row.student_names, { fallbackGrade: row.grade }) : escapeHtml(row[field] || (field === 'notes' && feeCells ? '-' : ''));
      return `<td${field === 'student_names' && studentAlignment === 'left' ? ' class="student-set-cell"' : ''}>${value}</td>`;
    };
    return `<div class="table-wrap business-table-scroll"><table class="uniform-table nowrap-table compact-rows business-sticky-table course-details-table ${className}" data-adaptive-table="true" data-adaptive-natural="true"><colgroup>${selection ? '<col data-column-type="select">' : ''}${rowIndexColumn()}${fields.map(column).join('')}${feeCells ? '<col data-column-type="money"><col data-column-type="money">' : ''}${salaryCells ? '<col data-column-type="full" data-alignment="right"><col data-column-type="full" data-alignment="right"><col data-column-type="full" data-alignment="center">' : ''}</colgroup><thead><tr>${selection ? '<th><input type="checkbox" class="query-course-select-all" aria-label="全选可修改课程"></th>' : ''}${rowIndexHeader()}${fields.map(field => `<th>${labels[field]}</th>`).join('')}${feeCells ? '<th>实际费用</th><th>规则费用</th>' : ''}${salaryCells ? '<th>基础课薪</th><th>绩效基数</th><th>规则薪资</th>' : ''}</tr></thead><tbody>${rows.map((row, index) => `<tr data-course-detail-id="${row.id}">${selection ? `<td><input type="checkbox" class="query-course-select" data-id="${row.id}" aria-label="选择课程${index+indexOffset+1}" ${row.can_edit_fee ? "" : "disabled"}></td>` : ""}${renderRowIndex(index,indexOffset)}${fields.map(field => cell(row, field)).join('')}${feeCells ? feeCells(row) : ''}${salaryCells ? salaryCells(row) : ''}</tr>`).join('')}</tbody></table></div>`;
  }
  function types(group) {
    return `<span class="inline-badges">${(group.course_types || [group.course_type]).filter(Boolean).map(type => `<span class="status-badge">${escapeHtml(type)}</span>`).join('')}</span>`;
  }
  function shell(title, body, extra = '', closeClass = 'dialog-close', closeAttributes = '') {
    return `<div class="modal-panel salary-workflow-panel responsive-content-panel ${extra}" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}"><div class="modal-head"><div class="modal-title">${escapeHtml(title)}</div><button class="btn ${closeClass}" ${closeAttributes}>关闭</button></div>${body}</div>`;
  }
  function dialog(title, body, { onClose = () => {}, beforeClose = () => {}, size = 'content' } = {}) {
    const focus = document.activeElement, element = document.createElement('div');
    element.className = 'modal-backdrop shared-course-dialog';
    element.innerHTML = shell(title, body, size === 'compact' ? 'compact-form-panel' : '');
    let closed = false;
    const close = () => {
      if (closed) return;
      beforeClose();
      closeCustomSelects(null, element);
      element.remove();
      cleanupCustomSelectPortals(element);
      closed = true;
      if (focus?.isConnected) focus.focus({ preventScroll: true });
      onClose();
    };
    element.querySelector('.dialog-close').onclick = close;
    element.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.stopPropagation(); close(); }
      if (event.key === 'Tab') {
        const items = [...element.querySelectorAll('button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),[tabindex="0"]')].filter(node => node.getClientRects().length);
        if (event.shiftKey && document.activeElement === items[0]) { event.preventDefault(); items.at(-1)?.focus(); }
        else if (!event.shiftKey && document.activeElement === items.at(-1)) { event.preventDefault(); items[0]?.focus(); }
      }
    });
    document.body.appendChild(element); element.querySelector('button').focus(); scheduleAdaptiveTableColumns();
    return { element, close };
  }
  return { table, dialog, shell, types };
})();

const ClassCourseUI = (() => {
  let active = null, generation = 0;
  const editable = () => canWriteData() && canView('classGroups') && ['owner', 'boss', 'admin', 'academic', 'jiaowu'].includes(auth.user?.role);
  const saveType = (groupKey, ids, type, mode, expected = undefined) => request('/api/class-groups/course-type', { method: 'PATCH', body: { group_key: groupKey, lesson_ids: ids, course_type: type, mode, expected } });
  const typeCell = row => `<td class="class-course-type" data-id="${row.id}" ${editable() ? 'role="button" tabindex="0" aria-haspopup="listbox"' : ''}><span class="lesson-inline-picker">${escapeHtml(row.course_type)}</span></td>`;
  function bindTypes(element, rows, save) {
    const byId = new Map(rows.map(row => [row.id, row]));
    element.querySelectorAll('.class-course-type').forEach(cell => {
      const row = byId.get(Number(cell.dataset.id));
      const open = () => { if (editable()) openInlineCustomPicker(cell, { id: row.id, field: 'course_type', choices: courseTypeSelectOptions(row.grade, row.course_type, false), onChange: async input => { try { await save(row, input.value); } catch (error) { cell.innerHTML = `<span class="lesson-inline-picker">${escapeHtml(row.course_type)}</span>`; showToast(error.message, 'error'); } } }); };
      cell.onclick = event => { if (!event.target.closest('.custom-select')) open(); };
      cell.onkeydown = event => { if (['Enter', ' '].includes(event.key)) { event.preventDefault(); open(); } };
    });
  }
  function close() { generation++; active?.close(); active = null; }
  async function details(group) {
    close();
    const token = generation;
    const result = await request('/api/class-groups/courses?' + new URLSearchParams({ key: group.group_key }), { cache: false });
    if (token !== generation || !auth.user || view !== 'classGroups' || !result.lessons.length) return;
    active = CourseDetails.dialog(`${group.teacher} · ${group.grade} · ${group.subject} · ${(group.course_types || [group.course_type]).join("、")} · 共${result.lessons.length}节课`, CourseDetails.table(result.lessons, { typeCell, className: 'class-course-details' }), { onClose: () => { active = null; generation++; } });
    bindTypes(active.element, result.lessons, async (row, type) => {
      await change(group, [row.id], type, 'lesson');
      if (view === 'classGroups' && token === generation) await details((state.class_groups || []).find(row => row.group_key === group.group_key) || group);
    });
  }
  async function change(group, ids, type, mode) {
    const account = auth.user?.id;
    const result = await saveType(group.group_key, ids, type, mode);
    if (!auth.user || auth.user.id !== account || view !== 'classGroups') return;
    const previous = state.class_groups;
    state.class_groups = result.class_groups;
    state.lesson_loaded_range = null;
    markLessonDerivedDataDirty();
    const updated = result.class_groups.find(row => row.group_key === group.group_key);
    const cell = document.querySelector(`.class-group-type-cell[data-id="${group.id}"]`);
    // A type change may reorder the table or coincide with other edits.
    if (cell && updated && previous.length === result.class_groups.length &&
        previous.every((row, i) => {
          const next = result.class_groups[i];
          return row.id === next.id && row.group_key === next.group_key && row.class_name === next.class_name &&
            row.students_display === next.students_display && row.course_count === next.course_count &&
            (row === group || row.course_types.join('\0') === next.course_types.join('\0'));
        })) {
      cell.innerHTML = `<span class="lesson-inline-picker">${CourseDetails.types(updated)}</span>`;
      scheduleAdaptiveTableColumns();
    } else rerenderContent(renderClassGroups);
    showToast(`已更新 ${result.updated} 节课程类型`);
  }
  function editName({ target }) {
    if (!target.matches(".class-name-cell[tabindex]") || !canWriteData()) return;
    const input = document.createElement("input");
    input.className = "cell-input wide class-group-field";
    input.dataset.id = target.dataset.id;
    input.dataset.field = "class_name";
    input.setAttribute("aria-label", "班级名");
    input.placeholder = "-";
    input.value = target.textContent;
    target.removeAttribute("tabindex");
    target.removeAttribute("role");
    target.replaceChildren(input);
    input.focus({ preventScroll: true });
  }
  function bind() {
    const table = document.querySelector('.class-group-table');
    if (!table) return;
    table.addEventListener('focusin', editName);
    table.onclick = table.onkeydown = event => {
      if (event.type === 'click' && event.target.matches('.class-name-cell[tabindex]')) return editName(event);
      if (event.target.closest('button,input,select,textarea,a,.custom-select,.class-name-cell')) return;
      const row = event.target.closest('.class-group-row');
      const cell = event.target.closest('.class-group-type-cell');
      if (!row || (event.type === 'keydown' && (!cell || !['Enter', ' '].includes(event.key)))) return;
      const group = state.class_groups.find(item => String(item.id) === row.dataset.classGroupId);
      if (!group?.course_count) return;
      if (!cell || !editable()) return details(group).catch(error => showToast(error.message, 'error'));
      event.preventDefault();
      event.stopPropagation();
      openInlineCustomPicker(cell, { id: group.id, field: 'course_type', choices: (group.course_types?.length > 1 ? '<option value="" selected disabled>请选择统一类型</option>' : '') + courseTypeSelectOptions(group.grade, group.course_type, false), onChange: async input => {
        if (input.value === group.course_type) return;
        if (group.course_count > 1 && !confirm(`将把该班级下 ${group.course_count} 节课程的类型统一调整为‘${input.value}’，是否继续？`)) return;
        try { await change(group, group.lesson_ids, input.value, 'class'); } catch (error) { showToast(error.message, 'error'); }
      } });
    };
  }
  return { bind, close, editable, saveType, typeCell, bindTypes };
})();
