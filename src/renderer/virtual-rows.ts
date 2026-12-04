import {useLayoutEffect, useRef, useState} from 'react';

export const rowHeight = 31;
const overscan = 8;

export function rowTop(index: number, expandedIndex: number, extra: number) {
  return index * rowHeight + (expandedIndex >= 0 && index > expandedIndex ? extra : 0);
}

export function rowWindow(count: number, scroll: number, height: number, expandedIndex = -1, extra = 0) {
  const end = rowTop(count, expandedIndex, extra);
  const start = Math.max(0, Math.min(scroll, end - height));
  const indexAt = (offset: number) => {
    const expandedTop = expandedIndex * rowHeight;
    if (expandedIndex < 0 || offset < expandedTop) return Math.floor(offset / rowHeight);
    if (offset < expandedTop + rowHeight + extra) return expandedIndex;
    return Math.floor((offset - extra) / rowHeight);
  };
  const first = Math.max(0, indexAt(start) - overscan);
  const last = Math.min(count, indexAt(start + height) + 1 + overscan);
  return {first, last, before: rowTop(first, expandedIndex, extra), after: end - rowTop(last, expandedIndex, extra)};
}

export function useVirtualRows(count: number, expandedIndex = -1) {
  const ref = useRef<HTMLDivElement>(null);
  const expandedRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({top: 0, height: 320});
  const [expanded, setExpanded] = useState({element: -1, extra: 0});
  const extra = expanded.element === expandedIndex ? expanded.extra : 0;
  const window = rowWindow(count, viewport.top, viewport.height, expandedIndex, extra);

  function measure() {
    const element = ref.current;
    if (!element || !element.clientHeight) return;
    const top = element.scrollTop;
    const style = getComputedStyle(element);
    const height = element.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    setViewport(old => old.top === top && old.height === height ? old : {top, height});
  }
  useLayoutEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver(measure);
    observer.observe(ref.current);
    measure();
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const row = expandedRef.current;
    if (!row) return;
    const observe = () => {
      const extra = Math.max(0, Math.ceil(row.getBoundingClientRect().height) - rowHeight);
      setExpanded(old => old.element === expandedIndex && old.extra === extra ? old : {element: expandedIndex, extra});
    };
    const observer = new ResizeObserver(observe);
    observer.observe(row);
    observe();
    return () => observer.disconnect();
  }, [expandedIndex, window.first, window.last]);

  function scrollTo(index: number) {
    const element = ref.current;
    if (!element || index < 0 || index >= count) return;
    const top = rowTop(index, expandedIndex, extra);
    const bottom = rowTop(index + 1, expandedIndex, extra);
    if (top < element.scrollTop) element.scrollTop = top;
    else if (bottom > element.scrollTop + viewport.height) element.scrollTop = bottom - viewport.height;
    measure();
  }
  return {...window, ref, expandedRef, onScroll: measure, scrollTo};
}
