import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

export type Lang = 'zh' | 'en';

const DICT = {
  zh: {
    'app.name': '教育业务 Agent',
    'login.subtitle': '对话式招生与经营助手 · 注册即用，多机构数据隔离',
    'login.tabAccount': '账号登录',
    'login.tabRegister': '注册机构',
    'login.tabDemo': '一键体验',
    'login.phone': '手机号',
    'login.phonePlaceholder': '请输入手机号',
    'login.password': '密码',
    'login.passwordPlaceholder': '请输入密码',
    'login.orgCode': '机构编码（同一手机号属于多个机构时必填）',
    'login.orgCodePlaceholder': '例如 demo-edu，可留空',
    'login.submit': '登录',
    'login.submitting': '登录中…',
    'login.demoHint': '演示账号：13800000003（招生顾问）/ 13800000002（校长），密码 Demo123456',
    'nav.ops': '经营',
    'nav.settings': '设置',
    'nav.digest': '今日待办',
    'nav.parent': '家长端',
    'nav.teacher': '老师端',
    'nav.views': '数据视图',
    'workbench.loading': '加载会话…',
    'parent.title': '启明教育 · 家长端',
    'parent.exit': '退出',
    'parent.noChild': '暂无孩子绑定',
    'parent.loading': '加载中…',
    'parent.retry': '重试',
    'parent.login': '家长登录',
    'parent.loginHint': '演示家长账号：13800138000 / Demo123456',
    'parent.backWorkbench': '返回机构工作台',
    'parent.bindTitle': '当前账号还没有绑定孩子',
    'parent.bindHint': '用家长手机号 + 学员姓名即可绑定（短信校验通道未配置）。',
    'parent.bindPhone': '家长手机号',
    'parent.bindName': '学员姓名',
    'parent.bindSubmit': '绑定孩子',
    'parent.binding': '绑定中…',
    'tab.home': '首页',
    'tab.schedule': '课表',
    'tab.attendance': '考勤',
    'tab.lessons': '课消',
    'tab.finance': '缴费',
    'tab.contracts': '合同',
    'tab.homework': '作业',
    'tab.comm': '沟通',
    'tab.growth': '成长',
    'tab.comments': '点评',
    'lang.toggle': 'EN',
  },
  en: {
    'app.name': 'Education Business Agent',
    'login.subtitle': 'Conversational enrollment & operations assistant · multi-tenant data isolation',
    'login.tabAccount': 'Sign in',
    'login.tabRegister': 'Register org',
    'login.tabDemo': 'One-click demo',
    'login.phone': 'Phone',
    'login.phonePlaceholder': 'Enter phone number',
    'login.password': 'Password',
    'login.passwordPlaceholder': 'Enter password',
    'login.orgCode': 'Org code (required when a phone belongs to multiple orgs)',
    'login.orgCodePlaceholder': 'e.g. demo-edu, optional',
    'login.submit': 'Sign in',
    'login.submitting': 'Signing in…',
    'login.demoHint': 'Demo: 13800000003 (consultant) / 13800000002 (principal), password Demo123456',
    'nav.ops': 'Operations',
    'nav.settings': 'Settings',
    'nav.digest': 'Today',
    'nav.parent': 'Parent',
    'nav.teacher': 'Teacher',
    'nav.views': 'Data',
    'workbench.loading': 'Loading session…',
    'parent.title': 'Qiming Education · Parent',
    'parent.exit': 'Sign out',
    'parent.noChild': 'No child linked',
    'parent.loading': 'Loading…',
    'parent.retry': 'Retry',
    'parent.login': 'Parent sign in',
    'parent.loginHint': 'Demo parent: 13800138000 / Demo123456',
    'parent.backWorkbench': 'Back to workbench',
    'parent.bindTitle': 'No child linked to this account yet',
    'parent.bindHint': 'Bind with parent phone + student name. SMS verification is not configured.',
    'parent.bindPhone': 'Parent phone',
    'parent.bindName': 'Student name',
    'parent.bindSubmit': 'Bind child',
    'parent.binding': 'Binding…',
    'tab.home': 'Home',
    'tab.schedule': 'Schedule',
    'tab.attendance': 'Attendance',
    'tab.lessons': 'Lessons',
    'tab.finance': 'Billing',
    'tab.contracts': 'Contracts',
    'tab.homework': 'Homework',
    'tab.comm': 'Messages',
    'tab.growth': 'Growth',
    'tab.comments': 'Comments',
    'lang.toggle': '中文',
  },
} as const;

export type I18nKey = keyof (typeof DICT)['zh'];

interface I18nValue {
  lang: Lang;
  setLang: (lang: Lang) => void;
  toggle: () => void;
  t: (key: I18nKey) => string;
}

const I18nContext = createContext<I18nValue | null>(null);
const STORAGE_KEY = 'va_lang';

function readLang(): Lang {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'en' ? 'en' : 'zh';
  } catch {
    return 'zh';
  }
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(readLang);
  const setLang = useCallback((next: Lang) => {
    setLangState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      /* 隐私模式下忽略持久化失败 */
    }
  }, []);
  useEffect(() => {
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
  }, [lang]);
  const value = useMemo<I18nValue>(
    () => ({
      lang,
      setLang,
      toggle: () => setLang(lang === 'zh' ? 'en' : 'zh'),
      t: (key) => DICT[lang][key] ?? DICT.zh[key],
    }),
    [lang, setLang],
  );
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nValue {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n must be used inside I18nProvider');
  return ctx;
}

export function LangToggle({ className = '' }: { className?: string }) {
  const { lang, toggle, t } = useI18n();
  return (
    <button
      type="button"
      onClick={toggle}
      title={lang === 'zh' ? 'Switch to English' : '切换到中文'}
      className={`shrink-0 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-[10.5px] font-medium text-slate-500 hover:text-slate-700 ${className}`}
    >
      {t('lang.toggle')}
    </button>
  );
}
