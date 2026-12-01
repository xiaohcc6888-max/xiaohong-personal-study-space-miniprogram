const auth = require("./utils/auth");
const timer = require("./utils/timer");
const api = require("./utils/api");
const config = require("./utils/config");

App({
  globalData: {
    user: null,
    apiBaseUrl: config.DEFAULT_API_BASE,
  },

  onLaunch() {
    this.globalData.apiBaseUrl = config.getApiBaseUrl();
    this.globalData.user = auth.getCachedUser();

    if (auth.isLoggedIn()) {
      auth
        .fetchSession()
        .then((session) => {
          if (session && session.user) {
            this.globalData.user = session.user;
            return timer.flushPendingFocus(api.post);
          }
          this.globalData.user = null;
          return null;
        })
        .catch(() => {
          /* 弱网时保留本地缓存，由页面交互时再提示 */
        });
    }
  },
});
