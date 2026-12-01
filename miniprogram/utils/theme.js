const { readStorage, writeStorage } = require("./config");

const THEME_STORAGE_KEY = "study_mp_palette";
const DEFAULT_THEME_KEY = "ocean";

const WEEKDAY_CHARS = ["日", "一", "二", "三", "四", "五", "六"];
let _lastTabBarThemeKey = "";

const THEMES = [
  {
    key: "ocean",
    name: "海洋蓝",
    tag: "浅海浮光",
    image: "/assets/themes/ocean.jpg",
    isDark: false,
    navBg: "#dff0f8",
    navText: "#000000",
    tabBg: "#f2f9fc",
    tabBorder: "white",
    tabColor: "#5a788c",
    tabSelected: "#0f6896",
    accent: "#0f6896",
    swatch: ["#89d0e8", "#0f6896"],
  },
  {
    key: "books",
    name: "午后图册",
    tag: "晴窗书页",
    image: "/assets/themes/books.jpg",
    isDark: false,
    navBg: "#efe5d6",
    navText: "#000000",
    tabBg: "#fbf6ee",
    tabBorder: "white",
    tabColor: "#7c6758",
    tabSelected: "#8c533c",
    accent: "#8c533c",
    swatch: ["#dfc39e", "#8c533c"],
  },
  {
    key: "stars",
    name: "星空",
    tag: "静谧星野",
    image: "/assets/themes/stars.jpg",
    isDark: true,
    navBg: "#0c152b",
    navText: "#ffffff",
    tabBg: "#0f1930",
    tabBorder: "black",
    tabColor: "#8d9db8",
    tabSelected: "#dce997",
    accent: "#dce997",
    swatch: ["#273b6e", "#dce997"],
  },
  {
    key: "aurora",
    name: "极光湖岸",
    tag: "湖畔极光",
    image: "/assets/themes/aurora.jpg",
    isDark: true,
    navBg: "#0d202b",
    navText: "#ffffff",
    tabBg: "#102531",
    tabBorder: "black",
    tabColor: "#88aca7",
    tabSelected: "#7fe0c2",
    accent: "#7fe0c2",
    swatch: ["#1e5a63", "#7fe0c2"],
  },
  {
    key: "mist",
    name: "暮山流雾",
    tag: "远山暮霭",
    image: "/assets/themes/mist.jpg",
    isDark: false,
    navBg: "#e6dfe1",
    navText: "#000000",
    tabBg: "#f7f2f3",
    tabBorder: "white",
    tabColor: "#79687d",
    tabSelected: "#7d4e63",
    accent: "#7d4e63",
    swatch: ["#c8b3bc", "#7d4e63"],
  },
  {
    key: "khaki",
    name: "卡其色",
    tag: "暖纸素笺",
    image: "/assets/themes/khaki.jpg",
    isDark: false,
    navBg: "#ece3d2",
    navText: "#000000",
    tabBg: "#f9f5ec",
    tabBorder: "white",
    tabColor: "#7f6d54",
    tabSelected: "#7b5826",
    accent: "#7b5826",
    swatch: ["#d8c7a8", "#7b5826"],
  },
];

function getTheme(key) {
  for (let i = 0; i < THEMES.length; i += 1) {
    if (THEMES[i].key === key) return THEMES[i];
  }
  return THEMES[0];
}

function getThemeKey() {
  const saved = readStorage(THEME_STORAGE_KEY);
  return getTheme(saved).key;
}

function setThemeKey(key) {
  const valid = getTheme(key).key;
  _lastTabBarThemeKey = "";
  writeStorage(THEME_STORAGE_KEY, valid);
  return valid;
}

function _resetTabBarCache() {
  _lastTabBarThemeKey = "";
}

function applyTheme(page, forcedKey) {
  const t = getTheme(forcedKey || getThemeKey());
  const themeClass = `theme-${t.key}${t.isDark ? " theme-dark" : ""}`;
  if (page && typeof page.setData === "function") {
    page.setData({
      themeKey: t.key,
      themeClass,
      themeImage: t.image,
      themeMeta: t,
      themes: THEMES,
    });
  }

  if (typeof wx !== "undefined") {
    const prevNavKey = page && page.__appliedNavThemeKey;
    const themeChanged = !page || prevNavKey !== t.key;
    if (themeChanged) {
      if (page) page.__appliedNavThemeKey = t.key;
      if (typeof wx.setNavigationBarColor === "function") {
        wx.setNavigationBarColor({
          frontColor: t.navText,
          backgroundColor: t.navBg,
          animation: { duration: prevNavKey ? 180 : 0, timingFunc: "easeInOut" },
          fail() {},
        });
      }
      if (typeof wx.setBackgroundColor === "function") {
        wx.setBackgroundColor({
          backgroundColor: t.navBg,
          backgroundColorTop: t.navBg,
          backgroundColorBottom: t.tabBg,
          fail() {},
        });
      }
    }
    if (typeof wx.setTabBarStyle === "function" && _lastTabBarThemeKey !== t.key) {
      wx.setTabBarStyle({
        color: t.tabColor,
        selectedColor: t.tabSelected,
        backgroundColor: t.tabBg,
        borderStyle: t.tabBorder,
        success() {
          _lastTabBarThemeKey = t.key;
        },
        fail() {},
      });
    }
  }

  return t;
}

function pad2(num) {
  return num < 10 ? `0${num}` : `${num}`;
}

function getPeriodInfo(ms) {
  const nowMs = typeof ms === "number" && Number.isFinite(ms) ? ms : Date.now();
  const bj = new Date(nowMs + 8 * 3600000);
  const hours = bj.getUTCHours();
  const minutes = bj.getUTCMinutes();
  const seconds = bj.getUTCSeconds();
  const month = bj.getUTCMonth() + 1;
  const day = bj.getUTCDate();
  const weekday = bj.getUTCDay();

  const totalMinutes = hours * 60 + minutes;
  let periodKey = "night";
  let periodLabel = "华灯静夜";
  if (totalMinutes >= 330 && totalMinutes < 510) {
    periodKey = "dawn";
    periodLabel = "晨光熹微";
  } else if (totalMinutes >= 510 && totalMinutes < 990) {
    periodKey = "day";
    periodLabel = "晴昼朗朗";
  } else if (totalMinutes >= 990 && totalMinutes < 1170) {
    periodKey = "dusk";
    periodLabel = "暮色温柔";
  }

  const secDeg = seconds * 6;
  const minDeg = minutes * 6 + seconds * 0.1;
  const hourDeg = ((hours % 12) + minutes / 60) * 30;

  return {
    key: periodKey,
    label: periodLabel,
    clockText: `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}`,
    shortTimeText: `${pad2(hours)}:${pad2(minutes)}`,
    dateText: `${month}月${day}日 周${WEEKDAY_CHARS[weekday]}`,
    hourDeg,
    minDeg,
    secDeg,
  };
}

module.exports = {
  THEMES,
  THEME_STORAGE_KEY,
  DEFAULT_THEME_KEY,
  getTheme,
  getThemeKey,
  setThemeKey,
  applyTheme,
  getPeriodInfo,
  _resetTabBarCache,
};
