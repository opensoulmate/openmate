'use client';
/**
 * 命令注册表（X1）——搜索命令注册表自动派生机制：页面/内容挂载即注册、卸载反注册，
 * CommandMenu 渲染=显式 commands prop ∪ 注册表（按 id 合并去重，显式优先）。
 * 随页面/内容增长自动扩容，禁手写清单维护。
 * 契约：registerCommands(id, cmds) 幂等覆盖同 id 批次；unregisterCommands(id) 移除；
 * useRegistryCommands() 响应式快照（useSyncExternalStore，快照缓存防重渲染环）。
 */
import { useSyncExternalStore } from 'react';
import type { CommandItem } from '../components/command-menu';

let entries = new Map<string, CommandItem[]>();
let snapshot: CommandItem[] = [];
const listeners = new Set<() => void>();

function rebuild() {
  snapshot = [...entries.values()].flat();
  listeners.forEach((l) => l());
}

/** 注册一批命令（同 id 覆盖式：页面挂载时调用，重复调用=幂等更新） */
export function registerCommands(id: string, cmds: CommandItem[]) {
  entries.set(id, cmds);
  rebuild();
}

/** 反注册（页面卸载时调用） */
export function unregisterCommands(id: string) {
  if (entries.delete(id)) rebuild();
}

/** 当前注册表快照（合并顺序=注册序；CommandMenu 再与显式 commands 按 id 去重合并） */
export function getRegistryCommands(): CommandItem[] {
  return snapshot;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** React 响应式订阅 */
export function useRegistryCommands(): CommandItem[] {
  return useSyncExternalStore(subscribe, getRegistryCommands, getRegistryCommands);
}
