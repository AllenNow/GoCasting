export function toast(title, icon = 'none') {
    wx.showToast({ title, icon, duration: 2000 });
}
export function confirm(title, content) {
    return new Promise((resolve) => {
        wx.showModal({
            title,
            content,
            success: (res) => resolve(!!res.confirm),
            fail: () => resolve(false),
        });
    });
}
export function prompt(title, placeholder = '') {
    return new Promise((resolve) => {
        wx.showModal({
            title,
            editable: true,
            placeholderText: placeholder,
            success: (res) => resolve(res.confirm ? String(res.content || '') : null),
            fail: () => resolve(null),
        });
    });
}
export function nav(url) {
    wx.navigateTo({ url });
}
// 迁移到 GoCasting 后，原 tabBar 页面降级为普通分包页面，这里统一用 navigateTo
export function switchTab(url) {
    wx.navigateTo({ url });
}
export function back() {
    wx.navigateBack({ delta: 1 });
}
