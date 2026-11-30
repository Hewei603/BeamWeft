import React, { createContext, useContext, useEffect, useState } from 'react';
import { translations } from './i18n';
import {currentLanguage, errorText} from './uiErrors';

const LanguageContext = createContext(null);
const languageKey = 'beamweft-language';

export function LanguageProvider({ children }) {
  const [lang, setLang] = useState(currentLanguage);

  useEffect(() => {
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : lang;
    try { globalThis.localStorage?.setItem(languageKey, lang); }
    catch { /* The preference still applies for this page. */ }
  }, [lang]);

  const t = (key) => {
    const parts = key.split('.');
    let obj = translations[lang];
    for (const part of parts) {
      if (obj == null) return key;
      obj = obj[part];
    }
    return obj ?? key;
  };

  // enum translator: maps backend English enum values to the current language
  const ENUM_ZH = {
    completed: '已完成', failed: '失败', running: '运行中', needs_input: '待补参数',
    pending: '待运行', draft: '草稿', ready: '就绪',
    high: '高', medium: '中', low: '低',
    inside: '带内', outside: '带外', edge: '带边',
    'Mirror M1': '腔镜 M1', 'Mirror M2': '腔镜 M2',
    'Crystal entrance': '晶体入射面', 'Crystal exit': '晶体出射面',
    uncertain: '待确认', damaged: '损坏', ok: '正常',
    private: '私有', project: '项目内', organization: '组织内',
  };
  const te = (value) => (lang === 'zh' && ENUM_ZH[value]) || value;

  return (
    <LanguageContext.Provider value={{ lang, setLang, t, te }}>
      {children}
    </LanguageContext.Provider>
  );
}

export function useLanguage() {
  return useContext(LanguageContext);
}

const chinese = (zh) => zh;
const english = (_zh, en) => en;

export function useUiText() {
  return useLanguage()?.lang === 'en' ? english : chinese;
}

export function useErrorText() {
  const lang=useLanguage()?.lang ?? 'zh';
  return error=>errorText(error,lang);
}
