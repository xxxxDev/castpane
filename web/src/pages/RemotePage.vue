<template>
  <!-- Remote (server/remote.js; first made after Sill): this Mac's
       screen or one of its windows, live, with clicks, scrolls and keys sent back. -->
  <f7-page name="remote" class="page-large-static remote-page" @page:afterin="load">
    <f7-navbar :title="ct('遠端')" large>
      <!-- Without a tab bar (a phone, a tablet): Settings from here. -->
      <f7-nav-right><f7-link class="remote-settings-link" icon-f7="gear_alt" :aria-label="ct('設定')" :title="ct('設定')" @click="setActiveTab('view-settings')"/></f7-nav-right>
    </f7-navbar>
    <p class="remote-note">{{ ct('把 Mac 上開著的 App 當成這台裝置的 App 來用，或看整個螢幕。開始前要再驗證一次（有通行密鑰就用密鑰，沒有就輸入密碼），8 小時內不用再驗證。') }}</p>
    <f7-block v-if="!supported" class="remote-error" role="alert">{{ ct('這個瀏覽器不支援影片解碼（WebCodecs），請改用新版的 Edge、Chrome 或 Safari。') }}</f7-block>
    <!-- With the server out of reach the note above the page says so (App.vue); the list's
         own network error is not repeated here. What the stream says still shows. -->
    <f7-block v-if="error && !(connectionTrouble && error === listError)" class="remote-error" role="alert">{{ error }}</f7-block>
    <!-- A Mac that did not take this page (still ending the viewer before): said of that Mac,
         with a Retry by hand, until a connect begins. Not while a connection's picture is up
         (see the list of Macs below). -->
    <f7-block v-if="busyMac && busyTile" class="remote-error remote-busy" role="alert"><span>{{ busyMac.text }}</span><button type="button" class="remote-pill busy-retry" :disabled="streaming || !busyTile.running" @click="connect(busyTile)">{{ ct('重試') }}</button></f7-block>

    <!-- Another Mac stands in while the main one is away (docs/multi-mac.md). -->
    <f7-block v-if="standingIn" class="remote-standin" role="status"><f7-icon f7="arrow_2_squarepath" :size="18"/><span>{{ ct('「{hub}」離線，現在由「{name}」接手。可以照常使用遠端；帳號設定要等它回來才能改。').replace('{hub}', () => standingIn.hubName).replace('{name}', () => standingIn.name) }}</span></f7-block>
    <f7-block-title>{{ ct('連線到 Mac') }}</f7-block-title>
    <!-- While a connection's picture is up it covers this page, and the list behind it takes
         nothing (the keyboard's focus and an assistive tool reach behind what covers): a Mac
         picked there would begin a connection over the one up, with what was chosen and still
         waited for on that one going to the other Mac. Another Mac is picked after leaving. -->
    <div class="remote-tiles" :inert="streaming">
      <!-- This Mac, then the other Macs that joined it (docs/multi-mac.md). -->
      <div v-for="m in machines" :key="m.id" class="remote-tile-wrap">
        <button type="button" class="remote-tile" :class="{disabled: !m.running || !supported, member: !m.local}" @click="streaming || connect(m)">
          <div class="remote-tile-shot"><img v-if="shots[m.id]" :src="shots[m.id]" alt=""/><f7-icon v-else f7="desktopcomputer" :size="44"/></div>
          <div class="remote-tile-name">{{ m.name }}</div>
          <div class="remote-tile-sub">{{ tileSub(m) }}</div>
        </button>
        <button v-if="!m.local && !standingIn" type="button" class="remote-tile-remove" :title="ct('移除這台 Mac')" @click="removeMac(m)"><f7-icon f7="xmark" :size="13"/></button>
      </div>
      <button v-if="canAdd" type="button" class="remote-tile add" @click="addMac">
        <div class="remote-tile-shot"><f7-icon f7="plus" :size="36"/></div>
        <div class="remote-tile-name">{{ ct('加入另一台 Mac') }}</div>
        <div class="remote-tile-sub">{{ ct('在這裡也能看到它的畫面') }}</div>
      </button>
    </div>
    <p v-if="machines.some(m => m.local && !m.running)" class="remote-note not-running">{{ ct('在這台 Mac 上打開 Castpane，或在選單列恢復分享，再回來這裡。') }}</p>

    <Teleport to="body">
      <div v-if="streaming" class="remote-stage" :class="{touch: isTouch}" :style="stageBox" @contextmenu.prevent>
        <!-- The bar: every window, the Desktop first, as Sill's bar of thumbnails. -->
        <!-- The Mac's desktops first, then the windows on the one picked: whole
             screens, each desktop, full-screen apps, the Dock. -->
        <div v-if="appMode !== 'home' && appMode !== 'os'" ref="headEl" class="remote-head" :class="{collapsed: headFolded && appMode === 'desktop'}">
        <!-- Back to the apps at the top left, the size and place an app's own bar has it. -->
        <div v-if="appMode === 'desktop'" class="remote-apphead remote-desktop-head">
          <button type="button" class="remote-apphead-back remote-desktop-back" :title="ct('首頁')" :aria-label="ct('首頁')" @click="goBack"><f7-icon f7="chevron_left" :size="18"/></button>
          <div class="remote-apphead-title">{{ ct('整個螢幕') }}</div>
          <!-- At the right of the bar, as an app's: the picture's numbers, then its buttons. -->
          <span class="remote-stats remote-nav-stats">{{ stats.fps }} fps · {{ stats.mbps }} Mbps<template v-if="stats.rtt"> · {{ stats.rtt }} ms · {{ stats.direct ? ct('直連中') : ct('中繼中') }}</template></span>
          <div class="remote-actions">
            <!-- The screens, desktops and windows fold away for a bigger picture. -->
            <button v-if="isTouch" type="button" class="remote-btn fold" :title="headFolded ? ct('展開視窗列') : ct('收起視窗列')" @pointerdown.prevent @mousedown.prevent @click="toggleHead"><f7-icon :f7="headFolded ? 'chevron_down' : 'chevron_up'" :size="16"/></button>
            <button v-if="isTouch && view.z > 1" type="button" class="remote-btn zoom" :title="ct('還原大小')" @click="smoothZoom = true;resetView()">1×</button>
            <!-- A computer: the picture's size, and what the bottom bar used to hold. -->
            <template v-if="!isTouch">
              <div class="remote-zoom">
                <button type="button" class="remote-btn zoom-out" :title="ct('縮小')" :disabled="view.z <= 1" @click="zoomStep(1 / 1.25)"><f7-icon f7="minus" :size="16"/></button>
                <button type="button" class="remote-btn size" :class="{on: sizeOpen}" :title="ct('畫面大小')" @click="sizeOpen = !sizeOpen;settingsOpen = false">{{ view.z <= 1 ? ct('適合') : Math.round(view.z * 100) + '%' }}</button>
                <button type="button" class="remote-btn zoom-in" :title="ct('放大')" :disabled="view.z >= 5" @click="zoomStep(1.25)"><f7-icon f7="plus" :size="16"/></button>
                <div v-if="sizeOpen" class="remote-menu remote-size-menu" @pointerdown.stop>
                  <button v-for="z in ZOOMS" :key="z" type="button" class="remote-menu-item" :class="{picked: zoomIs(z)}" @click="setZoom(z);sizeOpen = false">{{ z === 1 ? ct('適合畫面') : z * 100 + '%' }}<f7-icon v-if="zoomIs(z)" class="remote-menu-check" f7="checkmark_alt" :size="16"/></button>
                </div>
              </div>
              <button type="button" class="remote-btn clip" :class="{on: clipOpen}" :title="ct('剪貼簿')" @pointerdown.prevent @mousedown.prevent @click="clipOpen = !clipOpen"><f7-icon f7="doc_on_clipboard" :size="17"/></button>
            </template>
            <button v-if="!isTouch" type="button" class="remote-btn" :class="{on: keyboardOpen, hint: keyHint}" :title="ct('鍵盤')" @pointerdown.prevent @mousedown.prevent @click="toggleKeyboard"><f7-icon f7="keyboard" :size="18"/></button>
            <button v-if="!isTouch && canFullscreen" type="button" class="remote-btn fullscreen" :class="{on: fullscreen}" :title="ct('全螢幕顯示')" @pointerdown.prevent @mousedown.prevent @click="toggleFullscreen"><f7-icon :f7="fullscreen ? 'arrow_down_right_arrow_up_left' : 'arrow_up_left_arrow_down_right'" :size="17"/></button>
            <!-- On a phone the rest sit in one menu, so the bar keeps room for windows. -->
            <template v-if="isTouch">
              <button type="button" class="remote-btn more" :class="{on: menuOpen}" :title="ct('更多')" @pointerdown.prevent @mousedown.prevent @click="menuOpen = !menuOpen;settingsOpen = false"><f7-icon f7="ellipsis" :size="18"/></button>
            </template>
            <template v-else>
              <button type="button" class="remote-btn" :title="ct('重新整理視窗')" @click="list"><f7-icon f7="arrow_clockwise" :size="18"/></button>
              <button type="button" class="remote-btn" :title="ct('設定')" @click="settingsOpen = !settingsOpen;sizeOpen = false"><f7-icon f7="slider_horizontal_3" :size="18"/></button>
              <button type="button" class="remote-btn danger" :title="ct('中斷連線')" @click="disconnect"><f7-icon f7="xmark" :size="18"/></button>
            </template>
          </div>
        </div>
        <div v-if="appMode === 'desktop' && isTouch && groups.length > 1 && !headFolded" class="remote-desks" role="tablist">
          <button v-for="g in groups" :key="g.key" type="button" class="remote-desk" :class="{active: g.key === groupKey, current: g.current}" @click="groupKey = g.key">{{ g.label }}<span class="remote-desk-count">{{ g.items.length }}</span></button>
        </div>
        <div v-if="appMode === 'desktop' && isTouch && !headFolded" class="remote-bar">
          <div v-if="!headFolded" class="remote-thumbs" role="tablist">
            <button v-for="w in shownItems" :key="w.kind + w.id" type="button" class="remote-thumb" :class="{active: current && current.kind === w.kind && current.id === w.id}" :title="w.app ? w.app + ' · ' + w.title : w.title" @click="newPick(w);show(w)">
              <img v-if="w.thumb" :src="w.thumb" alt=""/><f7-icon v-else :f7="w.kind === 'display' ? 'desktopcomputer' : 'macwindow'" :size="20"/>
              <span>{{ w.kind === 'display' ? (w.all ? ct('所有螢幕') : ct('桌面') + (w.title.match(/\d+$/) ? ' ' + w.title.match(/\d+$/)[0] : '')) : (w.app || w.title) }}</span>
              <small v-if="w.kind === 'window' && w.here === false" class="remote-away">{{ ct('不在畫面上') }}</small>
            </button>
          </div>
        </div>
        <!-- An app's own bar: back to the home, its name, the keyboard and the rest. -->
        <div v-if="appMode === 'app'" class="remote-apphead">
          <button type="button" class="remote-apphead-back" :title="ct('首頁')" :aria-label="ct('首頁')" @click="goBack"><f7-icon f7="chevron_left" :size="18"/></button>
          <div class="remote-apphead-title">{{ appTitle }}</div>
          <span class="remote-stats remote-nav-stats">{{ stats.fps }} fps · {{ stats.mbps }} Mbps<template v-if="stats.rtt"> · {{ stats.rtt }} ms · {{ stats.direct ? ct('直連中') : ct('中繼中') }}</template></span>
          <button v-if="view.z > 1" type="button" class="remote-btn zoom" :title="ct('還原大小')" @click="smoothZoom = true;resetView()">1×</button>
          <button v-if="!isTouch" type="button" class="remote-btn keyboard" :class="{on: keyboardOpen}" :title="ct('鍵盤')" @pointerdown.prevent @mousedown.prevent @click="toggleKeyboard"><f7-icon f7="keyboard" :size="18"/></button>
          <button type="button" class="remote-btn more" :class="{on: menuOpen}" :title="ct('更多')" @pointerdown.prevent @mousedown.prevent @click="menuOpen = !menuOpen;settingsOpen = false"><f7-icon f7="ellipsis" :size="18"/></button>
        </div>
        <div v-if="menuOpen" ref="menuEl" class="remote-menu" :style="menuMax ? {maxHeight: menuMax + 'px'} : null" @pointerdown.stop>
          <template v-if="appMode === 'app' && currentWindow">
            <button v-if="appWindowCount > 1" type="button" class="remote-menu-item other-windows" @click="menuOpen = false;showWindows(currentWindow.bundle)"><f7-icon f7="rectangle_on_rectangle" :size="18"/>{{ ct('其他視窗（{n}）').replace('{n}', () => appWindowCount - 1) }}</button>
            <button v-if="macWindows" type="button" class="remote-menu-item minimize" @click="menuOpen = false;minimizeWindow(currentWindow)"><f7-icon f7="arrow_down_right_square" :size="18"/>{{ ct('縮到 Dock') }}</button>
            <button type="button" class="remote-menu-item close-window" @click="menuOpen = false;closeWindow(currentWindow)"><f7-icon f7="xmark_square" :size="18"/>{{ ct('關閉視窗') }}</button>
            <button v-if="mayQuit(currentWindow)" type="button" class="remote-menu-item quit-app" @click="menuOpen = false;quitApp(currentWindow)"><f7-icon f7="power" :size="18"/>{{ ct('結束 App') }}</button>
            <button v-if="mayQuit(currentWindow)" type="button" class="remote-menu-item force-quit" @click="menuOpen = false;forceQuit(currentWindow)"><f7-icon f7="exclamationmark_octagon" :size="18"/>{{ ct('強制結束') }}</button>
            <div class="remote-menu-sep"></div>
          </template>
          <template v-if="appMode === 'app'">
            <button type="button" class="remote-menu-item go-desktop" @click="menuOpen = false;goDesktop()"><f7-icon f7="desktopcomputer" :size="18"/>{{ ct('整個螢幕（遠端桌面）') }}</button>
            <button v-if="menuWindow?.bundle" type="button" class="remote-menu-item never-fit" @click="toggleNever"><f7-icon :f7="neverFits(menuWindow.bundle) ? 'checkmark_square' : 'square'" :size="18"/>{{ ct('這個 App 永不調整') }}</button>
            <button type="button" class="remote-menu-item fit-toggle" @click="toggleFit"><f7-icon f7="rectangle_compress_vertical" :size="18"/>{{ prefs.fit === false ? ct('視窗配合這台裝置：關') : ct('視窗配合這台裝置：開') }}</button>
          </template>
          <!-- On a phone the keyboard lives here. -->
          <button type="button" class="remote-menu-item keyboard" @pointerdown.prevent @mousedown.prevent @click="menuOpen = false;toggleKeyboard()"><f7-icon f7="keyboard" :size="18"/>{{ keyboardOpen ? ct('收起鍵盤') : ct('打開鍵盤') }}</button>
          <button type="button" class="remote-menu-item clipboard" @click="menuOpen = false;clipOpen = true"><f7-icon f7="doc_on_clipboard" :size="18"/>{{ ct('剪貼簿') }}</button>
          <div class="remote-menu-label">{{ ct('畫面大小') }}</div>
          <div class="remote-seg remote-sizes"><button v-for="z in ZOOMS" :key="z" type="button" :class="{on: zoomIs(z)}" @click="setZoom(z);menuOpen = false">{{ z === 1 ? ct('適合') : z * 100 }}</button></div>
          <div class="remote-menu-label">{{ ct('操作方式') }}</div>
          <button v-for="m in MODES" :key="m.id" type="button" class="remote-menu-item mode" :class="['mode-' + m.id, {picked: mode === m.id}]" @click="setMode(m.id);menuOpen = false"><f7-icon :f7="m.icon" :size="18"/>{{ ct(m.label) }}<f7-icon v-if="mode === m.id" f7="checkmark" :size="15" class="remote-menu-check"/></button>
          <div class="remote-menu-sep"></div>
          <button type="button" class="remote-menu-item space-prev" @click="space('ArrowLeft')"><f7-icon f7="arrow_left_square" :size="18"/>{{ ct('上一個桌面') }}</button>
          <button type="button" class="remote-menu-item space-next" @click="space('ArrowRight')"><f7-icon f7="arrow_right_square" :size="18"/>{{ ct('下一個桌面') }}</button>
          <button type="button" class="remote-menu-item refresh" @click="list();menuOpen = false"><f7-icon f7="arrow_clockwise" :size="18"/>{{ ct('重新整理視窗') }}</button>
          <button type="button" class="remote-menu-item settings" @click="menuOpen = false;settingsOpen = true"><f7-icon f7="slider_horizontal_3" :size="18"/>{{ ct('畫質設定') }}</button>
          <button type="button" class="remote-menu-item disconnect" @click="menuOpen = false;disconnect()"><f7-icon f7="xmark_circle" :size="18"/>{{ ct('中斷連線') }}</button>
        </div>
        <div v-if="settingsOpen" class="remote-settings" @pointerdown.stop>
          <div class="remote-set-title">{{ ct('畫質') }}</div>
          <div class="remote-seg"><button v-for="q in ['auto','low','standard','high','max']" :key="q" type="button" :class="{on: prefs.quality === q}" @click="setPref('quality', q)">{{ ct(QUALITY_LABEL[q]) }}</button></div>
          <div v-if="prefs.quality === 'auto'" class="remote-small auto-now quality-now">{{ ct('自動：目前') }} {{ ct(QUALITY_LABEL[auto.q]) }}</div>
          <div class="remote-set-title">{{ ct('解析度') }}</div>
          <div class="remote-seg"><button v-for="r in ['auto','1280','1920','2560','native']" :key="r" type="button" :class="{on: prefs.resolution === r}" @click="setPref('resolution', r)">{{ r === 'auto' ? ct('自動') : r === 'native' ? ct('原生') : r }}</button></div>
          <div v-if="prefs.resolution === 'auto'" class="remote-small auto-now resolution-now">{{ ct('自動：目前') }} {{ auto.res === 'native' ? ct('原生') : auto.res }}</div>
          <div class="remote-set-title">{{ ct('每秒畫面') }}</div>
          <div class="remote-seg"><button v-for="f in [30, 60]" :key="f" type="button" :class="{on: prefs.fps === f}" @click="setPref('fps', f)">{{ f }}</button></div>
          <p class="remote-small">{{ ct('網路慢時調低畫質或解析度，畫面會比較順。') }}</p>
          <p v-if="otherKeyboard" class="remote-small keys-note">{{ ct('鍵盤：Ctrl 等於 Mac 的 ⌘，Windows 鍵等於 ⌃，F5 重新整理；Ctrl+←→、Ctrl+Backspace、Home、End、Ctrl+Y 照 Windows 的習慣。瀏覽器自己留著的 Ctrl+W、Ctrl+T、Ctrl+N 要按全螢幕鈕才傳得到 Mac（Chrome、Edge）。') }}</p>
        </div>
        </div>

        <!-- A computer: the screens, desktops and windows in a column at the right of the picture. -->
        <div v-if="railShown" class="remote-rail" :class="{auto: railAuto, out: railAuto && !railHover}" :style="{top: headH + 'px'}" role="tablist" @mouseenter="railEnter" @mouseleave="railLeave">
          <div class="remote-rail-top"><span>{{ ct('視窗') }}</span><button v-if="!railAuto" type="button" class="remote-btn rail-fold" :title="ct('收起側欄')" :aria-label="ct('收起側欄')" @click="toggleHead"><f7-icon f7="sidebar_right" :size="16"/></button></div>
          <!-- Its groups (the screens, each desktop, the Dock) as headings, the one picked open with its windows under it. -->
          <template v-for="g in (groups.length > 1 ? groups : [{key: groupKey, items: shownItems}])" :key="'g' + g.key">
          <button v-if="groups.length > 1" type="button" class="remote-desk remote-rail-group" :class="{active: g.key === groupKey, current: g.current}" :aria-expanded="g.key === groupKey" @click="groupKey = g.key"><f7-icon :f7="g.key === groupKey ? 'chevron_down' : 'chevron_right'" :size="11"/><span class="remote-rail-label">{{ g.label }}</span><span class="remote-desk-count">{{ g.items.length }}</span></button>
          <template v-if="groups.length <= 1 || g.key === groupKey">
          <button v-for="w in g.items" :key="w.kind + w.id" type="button" class="remote-thumb" :class="{active: current && current.kind === w.kind && current.id === w.id}" :title="w.app ? w.app + ' · ' + w.title : w.title" @click="newPick(w);show(w)">
            <img v-if="w.thumb" :src="w.thumb" alt=""/><f7-icon v-else :f7="w.kind === 'display' ? 'desktopcomputer' : 'macwindow'" :size="20"/>
            <span>{{ w.kind === 'display' ? (w.all ? ct('所有螢幕') : ct('桌面') + (w.title.match(/\d+$/) ? ' ' + w.title.match(/\d+$/)[0] : '')) : (w.app || w.title) }}</span>
            <small v-if="w.kind === 'window' && w.here === false" class="remote-away">{{ ct('不在畫面上') }}</small>
          </button>
          </template>
          </template>
        </div>
        <button v-if="!isTouch && appMode === 'desktop' && !railAuto && headFolded && !dockOpen && !switcherOpen && !windowsOf" type="button" class="remote-rail-handle" :title="ct('展開側欄')" :aria-label="ct('展開側欄')" @click="toggleHead"><span></span></button>
        <!-- The Mac at its lock screen: its password asked here and typed into it. The Mac
             is locked again when the viewer leaves. While a menu or the settings hang from the
             bar, this is under them: it lay over their first items. -->
        <div v-if="macLocked && !unlockOpen" class="remote-locked" :class="{under: menuOpen || settingsOpen || sizeOpen}" @pointerdown.stop>
          <f7-icon f7="lock_fill" :size="15"/><span>{{ ct('這台 Mac 已鎖定') }}</span>
          <button type="button" class="remote-locked-open" @click="unlockOpen = true">{{ ct('輸入密碼解鎖') }}</button>
        </div>
        <div v-if="macLocked && unlockOpen" class="remote-unlock" @pointerdown.stop>
          <!-- Not a form, and not a password a browser keeps: it would offer to save the
               Mac's password for this site. -->
          <div class="remote-unlock-box">
            <f7-icon f7="lock_fill" :size="26"/>
            <div class="remote-unlock-title">{{ ct('這台 Mac 已鎖定') }}</div>
            <p>{{ ct('輸入 Mac 的登入密碼解鎖。密碼只送進 Mac 的鎖定畫面，不會存下來；離開遠端時 Mac 會再鎖上。') }}</p>
            <input ref="unlockField" v-model="unlockPw" class="remote-unlock-field" type="password" autocomplete="one-time-code" data-1p-ignore data-lpignore="true" @keydown.enter.prevent="sendUnlock" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="go" :disabled="unlockBusy" :placeholder="ct('Mac 的密碼')">
            <p v-if="unlockError" class="remote-unlock-error">{{ unlockError }}</p>
            <div class="remote-unlock-buttons">
              <button type="button" class="remote-unlock-later" @click="unlockOpen = false">{{ ct('稍後') }}</button>
              <button type="button" class="remote-unlock-go" :disabled="unlockBusy || !unlockPw" @click="sendUnlock">{{ unlockBusy ? ct('解鎖中…') : ct('解鎖') }}</button>
            </div>
          </div>
        </div>
        <!-- The home: the Mac's Dock kept open at its left, under the bar, its open apps beside it. -->
        <!-- CastpaneOS: on a computer, the Mac's windows as windows of this page (components/CastpaneDesk.vue). -->
        <CastpaneDesk v-if="appMode === 'os'" @app-menu="openDockMenu" ref="deskRef" :back="deskBackFor" :hint="deskHint" :hint-win="deskHintWin" :hint-go="deskHintGo" @lost="deskLost" :name="machineName" :stats="stats" :machine="machineId" :windows="orderedWindows" :icons="icons" :dock-apps="dockShown" :snaps="snaps" :others="dockOthers" :trash="dockTrash" @other="openDockOther" @trash="openDockTrash" @live="osFocus" @chosen="osChosen" @home="goHome" @all="osAllOpen = true;askIcons(true)" @desktop="goDesktop" @open="openWindow" @app="openApp" @close-window="closeWindow" @minimize="minimizeWindow"/>
        <!-- A Dock app's menu (right click), over everything. -->
        <div v-if="dockMenu" class="remote-dock-menu-layer" @pointerdown.self="dockMenu = null" @contextmenu.prevent="$event.pointerType && $event.pointerType !== 'mouse' ? null : (dockMenu = null)">
          <div class="remote-home-menu remote-dock-menu" :style="{left: dockMenu.x + 'px', top: dockMenu.y + 'px'}">
            <button type="button" class="new-window" @click="newWindowOf(dockMenu.a);dockMenu = null">{{ ct('新增視窗') }}</button>
            <button v-if="dockMenu.has" type="button" class="all-windows" @click="allWindowsOf(dockMenu.a);dockMenu = null">{{ ct('顯示所有視窗') }}</button>
            <button v-if="dockMenu.a.running" type="button" class="close-window quit" @click="quitApp({ bundle: dockMenu.a.bundle, app: dockMenu.a.name });dockMenu = null">{{ ct('結束') }}</button>
          </div>
        </div>
        <AppsPanel v-if="appMode === 'os' && osAllOpen" class="cp-apps" :apps="apps" :icons="icons" :launching="launching" @close="osAllOpen = false" @pick="(a) => { osAllOpen = false;openApp(a); }"/>
        <RemoteHome v-if="appMode === 'home'" :listed="listed" :os="osAvailable" @os="goOs" :name="machineName" :link="stats" :windows="orderedWindows" :apps="apps" :icons="icons" :launching="launching" :notice="notice" @all="askIcons(true)" @open="openWindow" @app="openApp" @desktop="goDesktop" @leave="disconnect" @windows="showWindows" :can-minimize="macWindows" :all-asked="allAppsAsked" @all-taken="allAppsAsked = 0" @close-window="closeWindow" @minimize="minimizeWindow">
          <template #dock><RemoteDock v-if="macWindows" docked @app-menu="openDockMenu" :apps="dockShown" :windows="dockWindows" :others="dockOthers" :trash="dockTrash" :icons="icons" @app="openApp" @window="openWindow" @other="openDockOther" @trash="openDockTrash"/></template>
        </RemoteHome>
        <!-- An app starting takes the Mac a few seconds: said wherever it was started from (the
             home, All apps, the Dock over an app or the whole screen), with a way to cancel. -->
        <div v-if="launching" class="remote-home-launching" :class="{over: appMode !== 'home' && appMode !== 'os'}" role="status">
          <img v-if="icons[launching]" :src="icons[launching]" alt=""/>
          <span class="remote-home-launching-text">{{ ct('正在打開「{name}」…').replace('{name}', () => launchingName) }}</span>
          <f7-preloader :size="18"/>
          <button type="button" class="remote-home-launching-cancel" :title="ct('取消')" :aria-label="ct('取消')" @click="cancelLaunch"><f7-icon f7="xmark" :size="13"/></button>
        </div>
        <!-- An app's windows to choose from (its card's number, or More › Other windows). -->
        <RemoteWindows v-if="windowsOf" :name="windowsOfName" :icon="icons[windowsOf] || ''" :windows="windowsOfList" :current-id="current?.kind === 'window' ? current.id : null" @pick="(w) => { windowsOf = '';openWindow(w); }" @close="windowsOf = ''" :can-quit="mayQuit(windowsOfList[0])" @quit="() => { const w = windowsOfList[0];windowsOf = '';quitApp(w); }" @force-quit="() => { const w = windowsOfList[0];windowsOf = '';forceQuit(w); }"/>
        <!-- The Mac's Dock, from the handle at the left edge (a slide from that edge is "back"). -->
        <button v-if="!isTouch && macWindows && appMode !== 'home' && appMode !== 'os' && !dockOpen && !switcherOpen && !windowsOf" type="button" class="remote-dock-handle" :title="ct('Dock')" :aria-label="ct('Dock')" @pointerdown.stop @click="openDock"><span></span></button>
        <RemoteDock v-if="dockOpen" :style="dockFoot ? {'--dock-foot': dockFoot + 'px'} : null" @app-menu="openDockMenu" :apps="dockShown" :windows="dockWindows" :others="dockOthers" :trash="dockTrash" :icons="icons" @app="(a) => { dockOpen = false;openApp(a); }" @window="(w) => { dockOpen = false;openDockWindow(w); }" @other="(i, o) => { dockOpen = false;openDockOther(i, o); }" @trash="dockOpen = false;openDockTrash()" @close="dockOpen = false"/>
        <div v-show="(appMode !== 'home' && appMode !== 'os') || (appMode === 'os' && osLive)" ref="area" class="remote-area" :class="{'beside-rail': rail, 'cp-live': appMode === 'os', 'cp-waiting': appMode === 'os' && !hasPicture, 'cp-typing': osTyping}" :style="appMode === 'os' && osLive ? osBox : null" @mousedown.prevent @pointerdown="down" @pointermove="move" @pointerup="up" @pointercancel="cancel" @wheel.prevent="wheel" @gesturestart="pinchStart" @gesturechange="pinchChange">
          <canvas ref="canvas" class="remote-canvas" :class="{hidden: !hasPicture, smooth: smoothZoom}" :style="view.z > 1 ? {transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})`} : null"></canvas>
          <div v-if="!hasPicture || notice" class="remote-notice">
            <template v-if="permission">
              <f7-icon f7="lock_shield" :size="36"/>
              <p>{{ ct('Castpane 還沒有這台 Mac 的權限。請到這台 Mac 的「系統設定 › 隱私權與安全性」，在「螢幕與系統錄音」和「輔助使用」打開 Castpane，然後重新連線。') }}</p>
              <p class="remote-small">{{ ct('缺少：') }}{{ permission }}</p>
              <button type="button" class="remote-pill" @click="askPermissions">{{ ct('在 Mac 上跳出權限要求') }}</button>
            </template>
            <template v-else><f7-preloader v-if="!startStuck" :size="28"/><p>{{ notice || ct('連線中…') }}</p><button v-if="startStuck" type="button" class="remote-pill start-retry" @click="retryStart">{{ ct('重試') }}</button></template>
          </div>
          <!-- Pointer mode: the Mac's pointer drawn here (its black arrow with a white edge), with a ring below it to drag it
               by, so the finger never covers what it points at. -->
          <template v-if="mode === 'pointer' && isTouch && hasPicture && handle">
            <svg class="remote-arrow" :style="{left: handle.cx + 'px', top: handle.cy + 'px'}" width="22" height="30" viewBox="0 0 22 30" aria-hidden="true"><path d="M3 2.5 L3 23 L8.1 18.3 L11.4 26.2 L14.9 24.7 L11.7 17 L18.5 17 Z" fill="#000" stroke="#fff" stroke-width="1.8" stroke-linejoin="round"/></svg>
            <div class="remote-ring" :class="{active: ring.active, holding: ring.holding}" :style="{left: handle.rx + 'px', top: handle.ry + 'px'}" @touchstart.stop.prevent @pointerdown.stop.prevent="ringDown" @pointermove.stop.prevent="ringMove" @pointerup.stop.prevent="ringUp" @pointercancel.stop.prevent="ringUp"></div>
          </template>
          <div v-if="mode === 'trackpad' && isTouch && hasPicture" class="remote-pad-hint">{{ ct('觸控板：滑動移動游標，點一下按一下，兩指滑動捲動') }}</div>
        </div>

        <!-- A phone's own way between apps: the bar at the bottom slid sideways goes to the app
             used before or after, slid up shows the open windows as cards. -->
        <div v-if="appMode === 'app' && isTouch && !keyboardOpen && !compose && !panel" class="remote-homebar" @pointerdown="barDown" @pointermove="barMove" @pointerup="barUp" @pointercancel="barCancel"><span></span></div>
        <div v-if="switcherOpen" class="remote-switcher" :class="switcherPhase" @pointerdown.self="switcherOpen = false">
          <div ref="cardsEl" class="remote-switcher-cards">
            <div v-for="w in switcherCards" :key="w.id" class="remote-switcher-card" :class="{now: current && w.id === current.id}" :data-id="w.id" :style="cardSwipe[w.id] ? {transform: `translateY(${cardSwipe[w.id]}px)`, opacity: Math.max(0.2, 1 + cardSwipe[w.id] / 300)} : null"
                 @pointerdown="cardDown($event, w)" @pointermove="cardMove($event, w)" @pointerup="cardUp($event, w)" @pointercancel="cardCancel(w)">
              <div class="remote-switcher-name">{{ w.app || w.title }}</div>
              <img v-if="snaps[w.id] || bigThumbs[w.id] || w.thumb" :src="snaps[w.id] || bigThumbs[w.id] || w.thumb" :class="{wide: !snaps[w.id] && w.width > w.height}" alt="" decoding="async"/>
              <div v-else class="remote-switcher-blank"><img v-if="icons[w.bundle]" :src="icons[w.bundle]" alt=""/></div>
            </div>
          </div>
          <div class="remote-switcher-hint">{{ ct('點一下打開，往上滑在 Mac 上關掉，長按有更多') }}</div>
          <!-- A card held down: what else can be done with its window. -->
          <div v-if="cardMenu" class="remote-card-menu-layer" @pointerdown.self="cardMenu = null">
            <div class="remote-card-menu" :style="{left: cardMenu.x + 'px', top: cardMenu.y + 'px'}">
              <button v-if="macWindows" type="button" class="minimize" @click="minimizeWindow(cardMenu.w);cardMenu = null">{{ ct('縮到 Dock') }}</button>
              <button type="button" class="close-window" @click="closeWindow(cardMenu.w);cardMenu = null">{{ ct('關閉視窗') }}</button>
              <button v-if="mayQuit(cardMenu.w)" type="button" class="quit-app" @click="quitApp(cardMenu.w);cardMenu = null">{{ ct('結束 App') }}</button>
              <button v-if="mayQuit(cardMenu.w)" type="button" class="force-quit" @click="forceQuit(cardMenu.w);cardMenu = null">{{ ct('強制結束') }}</button>
            </div>
          </div>
        </div>
        <!-- The pencil's field: text written on the phone, input method and all, and sent
             to where the Mac's cursor is in one go. -->
        <div v-if="compose" class="remote-compose" :class="{'beside-rail': rail}" @pointerdown.stop>
          <!-- A card as CC Agent's composer: several lines, growing; the round button at its
               bottom right sends (Return makes a new line here). -->
          <textarea ref="composeField" :value="composeText" class="remote-compose-field" rows="1" autocapitalize="off" autocomplete="off" autocorrect="off" spellcheck="false" :placeholder="ct('打好字，送到 Mac 的游標位置')" @input="composeInput" @compositionend="composeInput" @keydown="composeKey"></textarea>
          <button type="button" class="remote-compose-send" :title="ct('送出')" :aria-label="ct('送出')" @pointerdown.prevent @mousedown.prevent @click="sendCompose"><f7-icon f7="arrow_up" :size="17"/></button>
        </div>
        <!-- The clipboard both ways. -->
        <div v-if="clipOpen" class="remote-clip" :class="{'beside-rail': rail}" @pointerdown.stop>
          <button type="button" class="remote-clip-btn from-mac" @pointerdown.prevent @mousedown.prevent @click="copyFromMac"><f7-icon f7="arrow_down_doc" :size="17"/>{{ ct('拷貝 Mac 的剪貼簿') }}</button>
          <button type="button" class="remote-clip-btn to-mac" @pointerdown.prevent @mousedown.prevent @click="pasteToMac"><f7-icon f7="arrow_up_doc" :size="17"/>{{ ct('貼到 Mac 游標') }}</button>
        </div>
        <!-- The keys a phone's keyboard lacks; ⇧ ⌃ ⌥ ⌘ hold for the next key. A computer opens them with the keyboard button, for what its browser or keyboard won't send. -->
        <!-- On a phone: the keys a phone's keyboard lacks in one capsule, a page at a time
             sideways, with the keyboard's own round button beside it; ⇧ ⌃ ⌥ ⌘ hold for the
             next key. Always there, so the keyboard can be called up from it. -->
        <div v-if="isTouch && appMode !== 'home' && (appMode !== 'os' || osTyping)" class="remote-keys remote-keys-touch" :class="{'over-dock': dockOpen}" @mousedown.prevent @pointerdown.capture="rowPress = true" @pointerup.capture="rowRelease" @pointercancel.capture="rowRelease">
          <!-- As set in Settings › Remote › Key row (js/remotePrefs.js): a round button at most at
               the left, two at the right, four pages of keys between; any key in any of them. -->
          <template v-for="id in rowKeys.left" :key="'l' + id"><button v-if="keyDef(id)" type="button" :class="['remote-round', keyDef(id).cls, {on: keyDef(id).on}]" :data-key="id" :aria-pressed="keyDef(id).pressed" :title="keyDef(id).title" :aria-label="keyDef(id).title" @pointerdown.prevent @mousedown.prevent @click="keyDef(id).act()"><f7-icon :f7="keyDef(id).icon" :size="18"/></button></template>
          <div v-if="rowKeys.pages.length" class="remote-keys-box">
            <div ref="keyTrack" class="remote-keys-track" @scroll.passive="keyPaged">
              <div v-for="(pg, i) in rowKeys.pages" :key="i" class="remote-keys-page" :class="{few: pg.length <= 4}">
                <template v-for="id in pg" :key="id"><button v-if="keyDef(id)" type="button" :class="['remote-key', keyDef(id).cls, {on: keyDef(id).on}]" :data-key="id" :aria-pressed="keyDef(id).pressed" :title="keyDef(id).title" :aria-label="keyDef(id).title" @pointerdown.prevent @mousedown.prevent @click="keyDef(id).act()"><f7-icon v-if="keyDef(id).icon" :f7="keyDef(id).icon" :size="16"/><template v-else><span v-if="keyDef(id).shift" class="remote-key-mod">⇧</span>{{ keyDef(id).label }}</template></button></template>
              </div>
            </div>
          </div>
          <div v-if="rowKeys.pages.length > 1" class="remote-keys-dots" aria-hidden="true"><span v-for="i in rowKeys.pages.length" :key="i" :class="{on: i - 1 === keyPage}"></span></div>
          <template v-for="id in rowKeys.right" :key="'r' + id"><button v-if="keyDef(id)" type="button" :class="['remote-round', keyDef(id).cls, {on: keyDef(id).on}]" :data-key="id" :aria-pressed="keyDef(id).pressed" :title="keyDef(id).title" :aria-label="keyDef(id).title" @pointerdown.prevent @mousedown.prevent @click="keyDef(id).act()"><f7-icon :f7="keyDef(id).icon" :size="18"/></button></template>
        </div>
        <!-- A computer: the same keys as the phone's row (Settings › Remote › Key row, kept on the
             account), in one line, the room being there; its own keyboard needs no button. -->
        <div v-if="!isTouch && keyboardOpen" class="remote-keys" :class="{'beside-rail': rail}" @mousedown.prevent @pointerdown.capture="rowPress = true" @pointerup.capture="rowRelease" @pointercancel.capture="rowRelease">
          <template v-for="id in deskKeys" :key="id"><button v-if="keyDef(id)" type="button" :class="['remote-key', keyDef(id).cls, {on: keyDef(id).on}]" :data-key="id" :aria-pressed="keyDef(id).pressed" :title="keyDef(id).title" :aria-label="keyDef(id).title" @pointerdown.prevent @mousedown.prevent @click="keyDef(id).act()"><f7-icon v-if="keyDef(id).icon" :f7="keyDef(id).icon" :size="16"/><template v-else><span v-if="keyDef(id).shift" class="remote-key-mod">⇧</span>{{ keyDef(id).label }}</template></button></template>
        </div>
        <!-- In the phone keyboard's place: pages of keys, swiped sideways. -->
        <div v-if="panel" class="remote-panel" :class="{'beside-rail': rail}" @pointerdown.stop>
          <div ref="pagesEl" class="remote-pages" @scroll.passive="pageScroll">
            <div v-for="pg in PAGES" :key="pg.id" class="remote-page-grid" :class="['cols-' + pg.cols, 'page-' + pg.id]">
              <button v-for="k in pg.keys" :key="k.label" type="button" class="remote-pkey" @pointerdown.prevent @mousedown.prevent @click="press(k)">{{ ct(k.label) }}</button>
            </div>
          </div>
          <div class="remote-dots"><button v-for="(pg, i) in PAGES" :key="pg.id" type="button" :class="{on: i === pageNo}" :aria-label="ct(pg.name)" @click="goPage(i)"></button></div>
        </div>
        <textarea ref="typing" class="remote-typing" :disabled="fieldOff" :inputmode="isTouch && !keyboardOpen ? 'none' : 'text'" autocapitalize="off" autocomplete="off" autocorrect="off" spellcheck="false" aria-label="keyboard" @beforeinput="beforeInput" @input="typedAnyway" @compositionstart="compositionStart" @compositionend="compositionEnd" @keydown="keyDown" @keyup="keyUp" @paste="pasteFromHere" @blur="typingBlur"></textarea>

      </div>
    </Teleport>
  </f7-page>
</template>
<script setup>
import { setActiveTab } from '../js/tab-session.js';
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, nextTick, watch } from 'vue';
import { f7 } from 'framework7-vue';
import { ct } from '../js/text.js';
import { api } from '../js/api.js';
import { connectionTrouble } from '../js/auth.js';
import { adminProblem, withAdminAgain } from '../js/adminAgain.js';
import { passkeysWork, passkeyAgain, cancelled } from '../js/passkeys.js';
import { viewportBroken } from '../js/visibleHeight.js';
import RemoteHome from '../components/RemoteHome.vue';
import AppsPanel from '../components/AppsPanel.vue';
import CastpaneDesk from '../components/CastpaneDesk.vue';
import { deskWindows, keyLayout, rereadAccount, railAuto, directMode } from '../js/remotePrefs.js';
import RemoteWindows from '../components/RemoteWindows.vue';
import RemoteDock from '../components/RemoteDock.vue';
import { trustedPass } from '../js/trust.js';
import { noFit, neverFits, setNever, noteNarrow, forgetNarrow, noteApps } from '../js/noFit.js';

import { openRemote, remoteSupported, hevcDecodes, toPicture, codeOfChar, otherKeyboardKey, QUALITY, RESOLUTION, STEPS, autoStep } from '../js/remoteStream.js';

const supported = remoteSupported();
const machines = ref([]), standingIn = ref(null), error = ref(''), listError = ref(''), streaming = ref(false), items = ref([]), current = ref(null);
const macLocked = ref(false), unlockOpen = ref(false), unlockPw = ref(''), unlockBusy = ref(false), unlockError = ref(''), unlockField = ref(null);
let unlockTimer = 0;
watch(unlockOpen, (on) => { if (on) nextTick(() => unlockField.value?.focus()); else unlockPw.value = ''; });
// Sent once and forgotten here: the field is emptied as it goes.
function sendUnlock() {
  if (!unlockPw.value || unlockBusy.value) return;
  link?.send({ t: 'unlock', s: unlockPw.value });
  unlockPw.value = '';unlockBusy.value = true;unlockError.value = '';
  clearTimeout(unlockTimer);
  unlockTimer = setTimeout(() => { if (unlockBusy.value) { unlockBusy.value = false;unlockError.value = ct('Mac 沒有回應，請再試一次'); } }, 12000);
}
const hasPicture = ref(false), notice = ref(''), permission = ref(''), stats = reactive({ fps: 0, mbps: 0, rtt: 0, direct: false });
const keyHint = ref(false), keyboardOpen = ref(false), settingsOpen = ref(false), menuOpen = ref(false), held = reactive(new Set());
const canvas = ref(null), area = ref(null), typing = ref(null);
const clipOpen = ref(false), panel = ref(false), pageNo = ref(0), pagesEl = ref(null), compose = ref(false), composeText = ref(''), composeField = ref(null);
const isTouch = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
const mode = ref(isTouch ? (localGet('castpane-remote-mode') || 'direct') : 'direct');
const QUALITY_LABEL = { auto: '自動', low: '低', standard: '標準', high: '高', max: '最高' };
// The phone's capsule (as CC Agent's terminal keys): a terminal's on its first page, editing
// and moving keys on its third. `mods` go with the key, as well as those held.
const TERM_KEYS = [{ code: 'Escape', label: 'esc', name: 'esc' }, { code: 'Tab', label: 'tab', name: 'tab' }, { code: 'Tab', label: 'tab', name: '⇧tab', shift: true, mods: ['shift'] },
  { code: 'ArrowUp', icon: 'chevron_up', name: '↑' }, { code: 'ArrowDown', icon: 'chevron_down', name: '↓' }, { code: 'ArrowLeft', icon: 'chevron_left', name: '←' }, { code: 'ArrowRight', icon: 'chevron_right', name: '→' },
  { code: 'KeyC', label: '^C', name: '⌃C', mods: ['ctrl'] }];
const EDIT_KEYS = [{ code: 'Backspace', icon: 'delete_left', name: 'delete' }, { code: 'Enter', icon: 'return', name: 'return' }, { code: 'Home', label: 'home', name: 'home' }, { code: 'End', label: 'end', name: 'end' }, { code: 'PageUp', label: 'pgup', name: 'page up' }, { code: 'PageDown', label: 'pgdn', name: 'page down' }];
// The phone's capsule: which page of keys shows.
const keyTrack = ref(null), keyPage = ref(0);
// The row as set (js/remotePrefs.js), without the Dock on a Mac that cannot list it and
// without empty pages.
const rowKeys = computed(() => {
  const l = keyLayout.value, ok = (id) => id !== 'dock' || macWindows.value;
  return { left: l.left.filter(ok), right: l.right.filter(ok), pages: l.pages.map((p) => p.filter(ok)).filter((p) => p.length) };
});
const deskKeys = computed(() => [...rowKeys.value.left, ...rowKeys.value.pages.flat(), ...rowKeys.value.right].filter((id) => id !== 'kb'));
// What a key in the row is and does, wherever it is put. The keyboard's follows whether it is
// really up (the page's height), not the field's focus: on an iPhone a focused field does not
// mean a keyboard came up.
function keyDef(id) {
  const k = TERM_KEYS.find((x) => x.name === id) || EDIT_KEYS.find((x) => x.name === id);
  if (k) return { cls: 'term', icon: k.icon, label: k.label, shift: k.shift, title: k.name, act: () => press(k) };
  const m = MODS.find((x) => x.id === id);
  if (m) return { cls: 'mod', label: m.label, on: held.has(id), title: m.label, act: () => toggleMod(id) };
  switch (id) {
    case 'dock': return { cls: 'tool dock-btn', icon: 'rectangle_dock', on: dockOpen.value, pressed: dockOpen.value, title: ct('Dock'), act: () => (dockOpen.value ? (dockOpen.value = false) : openDock()) };
    case 'kb': return { cls: 'tool kb-btn', icon: kbShown.value ? 'keyboard_chevron_compact_down' : 'keyboard', title: kbShown.value ? ct('收起鍵盤') : ct('叫出鍵盤'), act: kbButton };
    case 'compose': return { cls: 'tool compose-btn', icon: compose.value ? 'square_pencil_fill' : 'square_pencil', on: compose.value, pressed: compose.value, title: ct('輸入文字'), act: toggleCompose };
    case 'clip': return { cls: 'tool clip-btn', icon: 'doc_on_clipboard', on: clipOpen.value, title: ct('剪貼簿'), act: () => { clipOpen.value = !clipOpen.value; } };
    case 'panel': return { cls: 'tool panel-btn', icon: 'square_grid_2x2', on: panel.value, pressed: panel.value, title: ct('按鍵面板'), act: togglePanel };
    case 'mission': return { cls: 'tool mission', icon: 'rectangle_3_offgrid', title: ct('指揮中心'), act: () => space('ArrowUp') };
    case 'space-left': return { cls: 'tool space-left', icon: 'arrow_left_square', title: ct('上一個桌面'), act: () => space('ArrowLeft') };
    case 'space-right': return { cls: 'tool space-right', icon: 'arrow_right_square', title: ct('下一個桌面'), act: () => space('ArrowRight') };
  }
  return null;
}
function keyPaged() { const el = keyTrack.value;if (el?.clientWidth) keyPage.value = Math.round(el.scrollLeft / el.clientWidth); }
// Whether a keyboard really covers the page now (fitViewport), for the round button.
const kbShown = ref(false);
function kbButton() {
  if (kbShown.value) { keyboardOpen.value = false;typing.value?.blur();return; }
  // Asked for but not up (a focus that came without a tap): this tap brings it.
  if (keyboardOpen.value) { typing.value?.focus({ preventScroll: true });return; }
  toggleKeyboard();
}
const MODS = [{ id: 'shift', label: '⇧' }, { id: 'ctrl', label: '⌃' }, { id: 'alt', label: '⌥' }, { id: 'meta', label: '⌘' }];
// The key panel's pages. A Mac has no Insert, so Tab sits there; the shortcuts are the
// Mac's own (Mission Control ⌃↑, Show Desktop F11); the number pad types its characters.
const PAGES = [
  { id: 'edit', name: '編輯鍵', cols: 4, keys: [
    { code: 'Home', label: 'Home' }, { code: 'End', label: 'End' }, { code: 'PageUp', label: 'PgUp' }, { code: 'Backspace', label: '⌫' },
    { code: 'Tab', label: 'Tab' }, { code: 'ArrowUp', label: '↑' }, { code: 'PageDown', label: 'PgDn' }, { code: 'Delete', label: 'Del' },
    { code: 'ArrowLeft', label: '←' }, { code: 'ArrowDown', label: '↓' }, { code: 'ArrowRight', label: '→' }, { code: 'Enter', label: 'Enter' }] },
  { id: 'shortcuts', name: '快捷鍵', cols: 3, keys: [
    { code: 'KeyC', mods: ['meta'], label: '拷貝' }, { code: 'KeyV', mods: ['meta'], label: '貼上' }, { code: 'KeyX', mods: ['meta'], label: '剪下' },
    { code: 'KeyZ', mods: ['meta'], label: '復原' }, { code: 'KeyZ', mods: ['shift', 'meta'], label: '重做' }, { code: 'KeyA', mods: ['meta'], label: '全選' },
    { code: 'KeyF', mods: ['meta'], label: '尋找' }, { code: 'KeyM', mods: ['meta'], label: '縮到 Dock' }, { code: 'KeyW', mods: ['meta'], label: '關閉視窗' },
    { code: 'Space', mods: ['meta'], label: 'Spotlight' }, { code: 'ArrowUp', mods: ['ctrl'], label: '指揮中心' }, { code: 'F11', mods: [], label: '顯示桌面' }] },
  { id: 'numbers', name: '數字鍵', cols: 4, keys: [
    ...'789-456*123/'.split('').map((c) => ({ text: c, label: c })), { text: '0', label: '0' }, { text: '.', label: '.' }, { code: 'Backspace', label: '⌫' }, { text: '+', label: '+' }] },
  { id: 'fn', name: '功能鍵', cols: 4, keys: Array.from({ length: 12 }, (_, i) => ({ code: 'F' + (i + 1), label: 'F' + (i + 1) })) },
];
// Native resolution by default: text on a Retina screen kept at 1920 across was soft.
// Choices kept from before this change (v missing) had 1920 as the
// default and move to native; one picked since stays.
const prefs = reactive({ quality: 'auto', resolution: 'auto', fps: 60, ...(JSON.parse(localGet('castpane-remote-prefs') || '{}')) });
if (!(prefs.v >= 2) && prefs.resolution === '1920') prefs.resolution = 'native';
// Native and standard were the defaults, not choices: they go to automatic. The whole screen
// sent at native on a phone (3642 wide from a MacBook) closed Safari's page within seconds.
if (!(prefs.v >= 3)) { if (prefs.resolution === 'native') prefs.resolution = 'auto';if (prefs.quality === 'standard') prefs.quality = 'auto';prefs.v = 3;localSet('castpane-remote-prefs', JSON.stringify(prefs)); }
// Automatic: a start by the device (a phone 1920, a tablet 2560, a computer what its window
// shows), then a step down after three seconds of frames waiting to be drawn and a step up
// after a while without, never past the device's top or below 1280 and low.
const deviceKind = () => (!isTouch ? 'computer' : Math.min(screen.width, screen.height) < 600 ? 'phone' : 'tablet');
const autoTop = () => (deviceKind() === 'computer' ? 'native' : '2560');
const zoomTop = () => (prefs.resolution === 'native' ? 'native' : autoTop());
function autoStart() {
  const kind = deviceKind();
  if (kind === 'phone') return { res: '1920', q: 'standard' };
  if (kind === 'tablet') return { res: '2560', q: 'standard' };
  const wide = Math.max(window.innerWidth, 1) * (window.devicePixelRatio || 1);
  return { res: STEPS.find((r) => r === 'native' || RESOLUTION[r] >= wide), q: 'high' };
}
const auto = reactive({ ...autoStart(), bad: 0, good: 0, upAfter: 30, cool: 0 });
const resolutionNow = () => (prefs.resolution === 'auto' ? auto.res : prefs.resolution);
const qualityNow = () => (prefs.quality === 'auto' ? auto.q : prefs.quality);
function autoAdjust(s) {
  const step = autoStep(auto, s, { res: prefs.resolution === 'auto', q: prefs.quality === 'auto', top: autoTop(), start: autoStart() });
  if (step === 'down') zoomNative.value = false;
  if (step) showCurrent();
}
// HEVC when this browser decodes it, until a stream shows it does not.
let useHevc = false;
hevcDecodes().then((yes) => { useHevc = yes; });
// Zoomed in on a picture made smaller than the Mac's: native while zoomed, so the detail is there.
const zoomNative = ref(false);
// The last picture of each Mac, for its tile; this Mac's under the key it always had.
const shotKey = (id) => (id === 'local' ? 'castpane-remote-shot' : `castpane-remote-shot-${id}`);
const shots = reactive({});
const canAdd = ref(false);
let machine = 'local';
let link = null;

function localGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function localSet(k, v) { try { localStorage.setItem(k, v); } catch {} }
function sessionGet(k) { try { return JSON.parse(sessionStorage.getItem(k) || 'null'); } catch { return null; } }
function sessionSet(k, v) { try { if (v == null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, JSON.stringify(v)); } catch {} }

async function load() {
  try {
    const r = await api('/remote/machines');
    machines.value = Array.isArray(r?.machines) ? r.machines : [];canAdd.value = !!r.canAdd;standingIn.value = r.standingIn || null;error.value = '';listError.value = '';
    for (const m of r.machines) if (!(m.id in shots)) shots[m.id] = localGet(shotKey(m.id)) || '';
  } catch (e) { error.value = listError.value = e.message; }
}
onMounted(load);
// Gone from the page: a connect still waiting (for its pass, say) opens nothing afterwards.
let gone = false;
onBeforeUnmount(() => { gone = true;disconnect(); });
// The Macs as they are now: one that joins, comes online or stops sharing shows up without
// a reload (a Mac that had just joined stayed Offline).
const listTimer = setInterval(() => { if (!streaming.value && document.visibilityState === 'visible') load(); }, 5000);
onBeforeUnmount(() => clearInterval(listTimer));
// Out of sight (another tab, another app, the phone locked) the session ends: the Mac stops
// capturing for nobody. Back within ten minutes, it opens again on the same Mac and the same
// screen or window by itself; it used to leave you at the list of Macs.
// Longer, it may be someone else's turn by then, so it waits for a tap.
const RESUME_WITHIN = 10 * 60 * 1000;
// resumeItem and resumeMode are what the connect opening now goes back to, set only by that
// connect (connect's `back`): one to another Mac, or chosen by hand, has none.
// hideGen: the times the page went out of sight. A hide lets go of what is still opening without
// counting as a choice (connectGen): someone who signs in while away for a code and comes back
// is taken on to the Mac they picked, however many times they left the page meanwhile.
let lastMachine = null, resume = null, resumeItem = null, resumeMode = null, hideGen = 0;
const machineKey = (m) => (m.local ? 'local' : m.id);
const onHidden = async () => {
  if (document.visibilityState === 'hidden') {
    // Only a session that was open is gone back to. One still opening (its pass on its way) is
    // let go, as is a resume still reading the list of Macs: neither opens later, in the
    // background or once the page is seen again.
    // Only a link that really opened (its socket said so) is gone back to.
    resume = streaming.value && linkOpen && lastMachine ? { key: machineKey(lastMachine), ...backOf(), at: Date.now() } : null;
    hideGen++;
    disconnect(true);
  } else if (document.visibilityState === 'visible' && !streaming.value) {
    const r = resume;resume = null;
    // Any connect, leave, hide or the page gone meanwhile (a Mac chosen by hand, say) wins over
    // this resume.
    const gen = connectGen, hg = hideGen;
    await load();
    if (!r || gen !== connectGen || hg !== hideGen || gone || Date.now() - r.at > RESUME_WITHIN || streaming.value || document.visibilityState !== 'visible') return;
    const m = machines.value.find((x) => machineKey(x) === r.key);
    if (m?.running) connect(m, false, { item: r.item, mode: r.mode, dropped: r.dropped, none: r.none, since: r.since, lostItem: r.lostItem }, false, true);
  }
};
document.addEventListener('visibilitychange', onHidden);
onBeforeUnmount(() => document.removeEventListener('visibilitychange', onHidden));

// A pass for a few hours, asked for with the admin's password (and code).
// alive(): whether the connect that asks still stands. Checked after each wait and before each
// step that shows something: one overtaken (another Mac chosen, the page hidden or gone) asks
// nothing more. A pass the person has just earned themselves (a passkey, the password dialog)
// is kept even so: it is the account's, and leaving the page for a code (the authenticator
// app) must not throw it away. earned(): told when that happened.
// sent(): whether a form already on screen, filled in and sent by its person, still counts (the
// page only hidden meanwhile, for the code, and seen again: the same choice, the page there).
async function getPass(fresh = false, alive = () => true, earned = () => {}, sent = alive) {
  // Set only by a hide or a choice: the helpers below check it before they ask anything.
  const kept = sessionGet('castpane-remote-pass');
  if (!fresh && kept && Date.parse(kept.expiresAt) > Date.now() + 60000) {
    // Asked first, so the picture opens only with a pass that works.
    let ok = false;
    try { ok = !!(await api('/remote/pass/check', { method: 'POST', body: JSON.stringify({ pass: kept.pass }) }))?.ok; } catch { /* asked again below */ }
    if (!alive()) return null;
    if (ok) return kept.pass;
    sessionSet('castpane-remote-pass', null);
  }
  // A device trusted for it (Settings › Account): nothing to ask (js/trust.js).
  const trusted = await trustedPass();
  if (!alive()) return null;
  if (trusted) { sessionSet('castpane-remote-pass', trusted);return trusted.pass; }
  // A passkey first (Face ID, Touch ID): no password or code then.
  // Cancelled, refused or none: the password, as before.
  if (passkeysWork()) {
    try {
      const passkey = await passkeyAgain('/remote/pass/passkey', alive);
      // Signed by the person: exchanged for a pass even if the page left sight meanwhile (they
      // did it; the pass is kept, and connect goes on with it once they are back).
      if (passkey) {
        const r = await api('/remote/pass', { method: 'POST', body: JSON.stringify({ passkey }) });
        sessionSet('castpane-remote-pass', r);earned();
        return alive() ? r.pass : null;
      }
      if (!alive()) return null;
    } catch (e) { if (!alive()) return null;if (!cancelled(e) && e.code !== 'PASSKEY_REFUSED') throw e; }
  }
  if (!alive()) return null;
  // An answer to the form its person sent (a wrong code, say) is marked so: said to them even if
  // the page was left meanwhile for the code and is seen again (sent), as it would have been.
  const r = await withAdminAgain(ct('連線到 Mac'), (again) => api('/remote/pass', { method: 'POST', body: JSON.stringify(again) }).catch((e) => { if (again.adminPassword && e && typeof e === 'object') e.fromForm = true;throw e; }), ct('請輸入你自己的密碼，開始遠端操作。'), alive, sent);
  if (!r) return null;
  sessionSet('castpane-remote-pass', r);earned();
  return alive() ? r.pass : null;
}

function tileSub(m) {
  if (m.local) return m.running ? ct('這台 Mac') : ct('Castpane 沒有在執行');
  if (!m.online) return ct('離線');
  return m.running ? '' : ct('沒有在分享');
}
// A one-time code for another Mac, shown with this Mac's address and what to do there.
async function addMac() {
  let r;
  try { r = await api('/remote/members/code', { method: 'POST', body: '{}' }); } catch (e) {
    return f7.dialog.alert(e.code === 'NO_PUBLIC_ADDRESS' ? ct('要先讓這台 Mac 有固定的 HTTPS 網址（自己的網域或 Tailscale），其他 Mac 才能加入。快速通道的網址每次都會變。') : e.message);
  }
  const d = f7.dialog.create({
    title: ct('加入另一台 Mac'),
    content: '<div class="remote-join"><ol><li class="j1"></li><li class="j2"></li><li class="j3"></li></ol><div class="remote-join-label j4"></div><div class="remote-join-value hub"></div><div class="remote-join-label j5"></div><div class="remote-join-value code"></div><div class="remote-join-note j6"></div></div>',
    buttons: [{ text: ct('完成'), onClick: () => load() }],
  }).open();
  const put = (sel, text) => { const el = d.el.querySelector(sel);if (el) el.textContent = text; };
  put('.j1', ct('在另一台 Mac 安裝並打開 Castpane。'));
  put('.j2', ct('打開它的 Settings › Other Macs。'));
  put('.j3', ct('填入下面的網址和配對碼，按 Join。'));
  put('.j4', ct('網址'));put('.hub', r.hub);
  put('.j5', ct('配對碼'));put('.code', r.code.replace(/^(.{4})/, '$1-'));
  put('.j6', ct('配對碼 10 分鐘內有效，只能用一次。'));
}
function removeMac(m) {
  f7.dialog.confirm(ct('移除後，這台 Mac 就不會再出現在這裡；要再看到它，得在那台 Mac 重新加入。'), ct('移除「{name}」？').replace('{name}', () => m.name), async () => {
    try { await api(`/remote/members/${encodeURIComponent(m.id)}`, { method: 'DELETE' });localSet(shotKey(m.id), '');delete shots[m.id];load(); } catch (e) { f7.dialog.alert(e.message); }
  });
}

// Each connect's number: one overtaken by a later one while it waited opens nothing.
let connectGen = 0;
// The link shown now has opened (its socket said so): only such a one is gone back to.
let linkOpen = false;
// The way to the Mac changed (the direct link opened or went): whether answers carry their
// request's number is learned again on this way, as a server on it may drop the numbers.
// numbersSeen: an answer with its number has come on this way, so numbers are not dropped on
// it; an answer without one to a numbered request is then not that request's (a stray), and is
// left alone rather than taken as a sign of a server that drops them.
let numbersSeen = false;
function wayChanged(lost = false) {
  if (lost) return remake();
  macNumbered = false;macWideShots = false;numbersSeen = false;macStarts = false;
  link?.send({ t: 'status' });
}
// The direct link went. What was on its way by it (a start, a size, a paste, their answers) may
// have gone with it or may still come, by the socket or not at all, and what the socket still
// brings may be older than what the link did: none of that can be told apart. So the connection
// is made again, on the same Mac and to the same choice (the window or screen chosen last, the
// mode), as a setting changed does: nothing of the one before reaches the new one, and nothing
// on its way is done twice (a paste, a key) or by guess. The new one does not offer the direct
// link for a while (DIRECT_REST): one that keeps failing does not make it again and again.
const DIRECT_REST = 2 * 60 * 1000;
let directLostAt = -Infinity;
const directNow = () => (Date.now() - directLostAt < DIRECT_REST ? 'off' : directMode.value);
function remake() {
  // Taken over by another page, or ended on the Mac: not taken back (the server may not have said
  // so yet; it refuses one that would, server/remote.js).
  if (!streaming.value || !lastMachine || !link || replacedHere) return;
  // Keys held down by the link are let go by the socket first (their key-up may have been lost).
  for (const code of sentDown) link.send({ t: 'key', code, down: false, mods: [] });
  const m = lastMachine, back = backOf();
  directLostAt = Date.now();
  disconnect();connect(m, false, back, false, true);
  // Said: a Mac unlocked from here is locked again as when leaving (its session ended), and asks
  // for its password here again.
  toast(ct('直連中斷，已經改走伺服器重新連線。'));
}
// "Try again" on a start never answered: connected again, on the same Mac, to the same choice.
// On a picture the Mac turned to another by itself, or a start whose error could not be told
// from another's (takenOver): the one wanted is asked for again on this connection, which still
// answers.
function retryStart() {
  const here = takenOver;
  startStuck.value = false;takenOver = false;
  if (!streaming.value || !lastMachine || !link) return;
  if (here) {
    if (wanted && !startsOut.length) { notice.value = '';reaskedAt = Date.now();show(items.value.find((x) => sameTarget(x, wanted)) || wanted); }
    return;
  }
  const m = lastMachine, back = backOf();
  disconnect();connect(m, false, back, false, true);
}
// back: what to open again on this Mac ({ item, mode }), given only by a resume of it (or the
// direct link's setting changed): no other connect takes it.
// retried: this is the one try again after a refusal (none after it). fresh: the kept pass is
// not tried first (it was just refused); a pass earned during that try is, when it goes on.
// again: made again by the page itself (the direct link gone, a hide, a setting): the server is
// told which connection of this page it follows (pageWas), and takes it only if no other page
// has taken the Mac since (server/remote.js); a page told it was replaced makes none.
let pageWas = '', replacedHere = false;
// Not a secret (it only keeps one page from taking another's place): any browser's random will do.
const pageId = () => Array.from(typeof crypto !== 'undefined' && crypto.getRandomValues ? crypto.getRandomValues(new Uint8Array(12)) : Array.from({ length: 12 }, () => Math.floor(Math.random() * 256)), (b) => b.toString(16).padStart(2, '0')).join('');
// A Mac that refused this page as busy: which one and what is said of it. Its own, not the
// list's error (the list is read again every few seconds), and gone once a connect begins, to
// that Mac or another: one Mac's is never left over another's.
const busyMac = ref(null);
const busyTile = computed(() => machines.value.find((x) => x.id === busyMac.value?.id) || null);
// Seconds of a clean-up still going on the Mac from which it counts as stuck: one that works
// ends within the 20 the Mac waits before it refuses.
const BUSY_STUCK = 60;
async function connect(m, retried = false, back = null, fresh = retried, again = false) {
  if (!m?.running || !supported) return;
  busyMac.value = null;
  const gen = ++connectGen, hg = hideGen;
  // A resume of another Mac, or of this one, waiting: this connect is the one that counts.
  resumeItem = null;resumeMode = null;
  machine = m.local ? 'local' : m.id;lastMachine = m;
  // The Trash's window stays the Trash's only when this connection goes back to it, or to the
  // desk it is still the Trash's on.
  // To it (itself): put in front again by itself; or, on the desk, still offered by its hint
  // (in the Mac's Dock, or no longer placed there), where the person's own press brings that
  // very window.
  // To the desk: with another window to put in front again or offered by its hint (another),
  // or with nothing to put in front again (none: none was in front, or what was is given up
  // on, gone or not back in time). None of these was a choice of another window: one put in
  // front by hand had ended it there and then (osFocus), so what is still kept here was kept
  // through a window the desk brought in front by itself. The window gone back to is not made
  // the Trash's by this, and the Trash's is not brought out: it is only still known when the
  // person takes it out.
  const onDesk = back?.mode === 'os';
  const bin = back?.item || (onDesk && (back.dropped === 'dock' || back.dropped === 'unplaced') ? back.lostItem : null);
  const itself = bin?.kind === 'window' && bin.id === trashWindow && (!bin.bundle || bin.bundle === FINDER);
  const another = onDesk && bin?.kind === 'window' && bin.id !== trashWindow;
  const none = onDesk && !bin;
  if (!(itself || another || none)) trashWindow = null;
  const alive = () => gen === connectGen && hg === hideGen && !gone && document.visibilityState !== 'hidden';
  const sent = () => gen === connectGen && !gone && document.visibilityState === 'visible';
  let pass, earned = false;
  try { pass = await getPass(fresh, alive, () => { earned = true; }, sent); } catch (e) { if (alive() || (e?.fromForm && sent())) f7.dialog.alert(adminProblem(e) || e.message);return; }
  // Overtaken by another connect, left (the home, another Mac), the page gone or out of sight
  // by the time the pass came: nothing opens, in the background least of all.
  // Except one let go only by the page being hidden while its person was signing in (away for
  // the code) and seen again since, nothing else chosen: their sign-in goes on to this Mac.
  if (!pass && earned && gen === connectGen && !gone && document.visibilityState === 'visible') { connect(m, retried, back, false, again);return; }
  if (!pass || !alive()) return;
  // This connection begins with nothing chosen, asked or waited for by one before it. One that
  // ends lets go of it all itself (endOps), but what is done after it has ended is of none: a
  // dialog of it still up (an app that opened no window, one only the whole screen shows) has
  // the whole screen chosen with no connection to take it, and the start set going then would
  // be sent on this one, to this Mac, with the field to type by open on its home.
  endOps();
  resumeItem = back?.item || null;resumeMode = back?.mode || null;resumeSince = back?.since || Date.now();pickByHand = !!back?.dropped;lostHow = lostWhy(back?.dropped);lostItem = back?.lostItem || null;resumeNone = !!back?.none;
  streaming.value = true;listed.value = false;listAsked = 0;fitOnce.clear();macLocked.value = false;unlockOpen.value = false;unlockBusy.value = false;unlockError.value = '';hasPicture.value = false;notice.value = pickByHand ? ct('原本的視窗已經不在了，請從清單另選一個。') : '';permission.value = '';items.value = [];current.value = null;stats.rtt = 0;stats.direct = false;
  startApps(m);
  await nextTick();
  // Hidden, another chosen or left meanwhile: no socket for it.
  if (!alive() || !canvas.value) { if (gen === connectGen) streaming.value = false;return; }
  let mine = null;
  const me = pageId(), was = again ? pageWas : '';
  if (!again) replacedHere = false;
  // Only the link shown now speaks to the page: one replaced (connected again, another Mac)
  // and still closing is not heard.
  const fromMine = (fn) => (...args) => { if (mine && link === mine) fn(...args); };
  try {
  link = mine = openRemote({
    pass, machine: machine === 'local' ? '' : machine, canvas: canvas.value, direct: directNow(), page: me, was,
    onState(state) {
      // A link already replaced (connected again) closing late: not the one shown now.
      if (mine && link !== mine) return;
      // The direct link gone: keys held down by it are let go (their key-up may have been lost).
      if (state === 'direct-lost') { for (const code of sentDown) link?.send({ t: 'key', code, down: false, mods: [] });sentDown.clear();held.clear();return; }
      if (state === 'open') { linkOpen = true;pageWas = me;return; }
      if (state === 'refused') { const still = backWaited(back);endOps();link = null;streaming.value = false;sessionSet('castpane-remote-pass', null);if (!retried) connect(m, true, still ? back : null, true, again);else error.value = ct('無法連線，請重新整理頁面後再試。');return; }
      // Closed from the other end: ended as leaving does, so nothing of it (a draft, keys held,
      // a paste or a window on its way) is carried over to the next Mac.
      if (state === 'closed' && streaming.value) disconnect();
    },
    onMessage: fromMine(onMessage),
    onStats: fromMine((s) => { Object.assign(stats, s);autoAdjust(s); }),
    // The way it goes and its round trip, on the home too (no picture there to bring the figures).
    onLink: fromMine((l) => { const moved = l.direct !== stats.direct, lost = stats.direct === true && l.direct === false;Object.assign(stats, l);if (moved) wayChanged(lost); }),
    // Once: a second HEVC config (a key frame's) refused too asks nothing more.
    onCodecFailed: fromMine(() => { if (!useHevc) return;useHevc = false;showCurrent(); }),
    onFrame: fromMine(pictureDrawn),
    // What is typed, pressed, pointed or scrolled at the picture shown goes only while it can
    // take it (live): one whose start is not answered, one left for another being made its
    // shape, one the Mac said is closed or gone would have the Mac give it to whatever it has
    // in front. Asked by the link where things go out, so every way in (the field, the keys'
    // row and panel, the pencil's card, a paste, the pointer) is held to it.
    mayAct: () => live.value,
  });
  } catch (e) {
    // Could not open (the picture's canvas gone meanwhile): back to the list, to try again.
    if (link === mine) link = null;
    streaming.value = false;error.value = e.message;
  }
}

// Whether the last tap was on a text field: the Mac said so for the point under the
// finger, or the focus went into a field with this tap (a web page's field often answers
// the point with the text inside it, not the field), or
// the text cursor is now right where the finger was.
let focusWas = null;
const tappedFieldNow = (msg) => (probeAnswer?.n === probeN && !!probeAnswer.editable)
  || (msg?.editable && focusWas === false)
  || (msg?.editable && Array.isArray(msg.caret) && lastTap && Math.abs(msg.caret[0] + msg.caret[2] / 2 - lastTap.x) < 0.06 && Math.abs(msg.caret[1] + msg.caret[3] / 2 - lastTap.y) < 0.06);
// stale: sent the server's way before the direct link carried anything (remoteStream): older than
// what the direct link already said.
function onMessage(msg, stale = false) {
  // The Mac says a picture stopped: what was typed at it and still waits for the direct link is
  // not sent (what the page asked meanwhile waits there too: this stop is not its answer). By
  // whichever way it is said.
  if (msg.t === 'stopped') link?.dropHeld?.();
  if (msg.t === 'status') {
    macWindows.value = msg.windows === true;
    macRaise.value = msg.raise === true;
    // Requests numbered and the numbers given back (clipboard, fit): a Mac from before has none.
    // Learned from the way in use: one from before it opened is not this way's.
    if (!stale) { macNumbered = msg.numbered === true;macWideShots = msg.wideShots === true;macStarts = msg.startNumbered === true; }
    if (macWindows.value) link?.send({ t: 'dock' });
    const missing = [!msg.screen && ct('螢幕與系統錄音'), !msg.accessibility && ct('輔助使用')].filter(Boolean);
    permission.value = missing.join('、');
    if (msg.screen) { list();if (appMode.value === 'home') link?.send({ t: 'apps' }); }
    // Without the permissions there is nothing to show: the notice that asks for them.
    else if (appMode.value === 'home') appMode.value = 'desktop';
  } else if (msg.t === 'locked') {
    if (msg.locked && !macLocked.value) { unlockOpen.value = true;unlockError.value = ''; }
    macLocked.value = !!msg.locked;
    if (!msg.locked) { unlockOpen.value = false;unlockBusy.value = false; }
  } else if (msg.t === 'unlocked') {
    clearTimeout(unlockTimer);unlockBusy.value = false;
    if (msg.ok) unlockOpen.value = false;
    else { unlockError.value = msg.busy ? ct('試太快了，請等幾秒再試') : ct('沒有解鎖：密碼可能不對，請再試一次');nextTick(() => unlockField.value?.focus()); }
  } else if (msg.t === 'list') {
    items.value = msg.items || [];listed.value = true;listAsked = 0;if (listAgain) list();
    // A start in doubt whose picture is not in the list: gone.
    if (startsOut[0]?.doubt && !items.value.some((x) => sameTarget(x, startsOut[0]))) doubtSettled(startsOut[0]);
    // An app with a window that the Dock does not show as running (started from All apps, or
    // on the Mac): the Dock asked again, as the Mac's shows it there now.
    if (macWindows.value && Date.now() - dockAskedAt > 3000) {
      // Once for each app: one the Mac's Dock never lists (an app kept outside the usual
      // folders) is not asked for at every list.
      const running = new Set(dockApps.value.filter((d) => d.running).map((d) => d.bundle));
      const fresh = [...new Set(items.value.filter((w) => w.kind === 'window' && w.dock !== false && w.bundle && !running.has(w.bundle) && !dockAskedFor.has(w.bundle)).map((w) => w.bundle))];
      if (fresh.length) { for (const b of fresh) dockAskedFor.add(b);dockAskedAt = Date.now();link?.send({ t: 'dock' }); }
    }
    if (bigWanted) { bigWanted = false;for (const w of items.value) if (w.kind === 'window' && w.thumb && recentWindows.value.some((r) => r.id === w.id)) bigThumbs[w.id] = w.thumb; }
    if (appMode.value !== 'desktop') { appsListed();return; }
    if (!current.value && items.value.length) {
      // Gone back to: that window or screen, never another in its place (the whole screen for a
      // window left out of this list a moment). Opened first: the first screen.
      // One given up on: picked by hand from now on (pickByHand), nothing taken in its place.
      if (!resumeItem) { if (!pickByHand) show(items.value[0]);return; }
      const back = items.value.find((w) => sameTarget(w, resumeItem));
      const late = Date.now() - resumeSince > RESUME_WAIT;
      if (back && !late && sameItem(back, resumeItem)) { resumeItem = null;return show(back); }
      if (back || late) { resumeItem = null;pickByHand = true;notice.value = ct('原本的視窗已經不在了，請從清單另選一個。');return; }
      notice.value = ct('正在找原本的視窗…');
    }
  } else if (msg.t === 'started') {
    // The answer of a start since overtaken (another chosen, or left), or of none: nothing of it
    // is shown.
    if (!startAnswered(msg)) return;
    // On the desk only the window in front now: a started of one before (late by the other way)
    // changes nothing.
    if (appMode.value === 'os' && osLive.value && (msg.kind !== 'window' || msg.id !== osLive.value.id)) return;
    // Said gone on this connection (a list without it while its start was in doubt, or a start's
    // own error) and now started all the same, as what is wanted: it is there. What was noted is
    // taken back with the notice, so a connection made again goes back to it. Only this does it:
    // not a list that has it again, nor a started that is not shown (another picture's, one of a
    // start since overtaken, a number of no start on its way).
    if (sameTarget(msg, goneTarget)) goneTarget = null;
    if (sameTarget(msg, dead.value)) dead.value = null;
    started.value = { kind: msg.kind, id: msg.id };
    // Its picture from now on (one asked for at once, with its config; a Mac from before: its
    // config, come before its started, taken now).
    const configKept = link?.pictureStarted?.();
    if (osWaitStart !== null && msg.kind === 'window' && msg.id === osWaitStart) osWaitStart = null;
    if (!current.value || current.value.kind !== msg.kind || current.value.id !== msg.id) resetView();
    current.value = { kind: msg.kind, id: msg.id };notice.value = '';
    if (configKept) onMessage({ t: 'config' });
    // A window that sends no picture: timed from its start answered, not from its choice.
    armPictureWatch(msg);
  } else if (msg.t === 'apps' || msg.t === 'icons' || msg.t === 'launched' || msg.t === 'fitted' || msg.t === 'dock' || msg.t === 'dock-opened' || msg.t === 'quit') {
    appsMessage(msg);
  } else if (msg.t === 'caret') {
    if (keyboardOpen.value && Array.isArray(msg.caret) && !zoomTo) keepInSight({ x: msg.caret[0] + msg.caret[2] / 2, y: msg.caret[1] + msg.caret[3] / 2 });
  } else if (msg.t === 'probe') {
    probeAnswer = msg;
  } else if (msg.t === 'clipboard') {
    clipAnswer('clipboard', msg);
  } else if (msg.t === 'clipboard-changed') {
    macCopied = true;
    if (!isTouch && document.hasFocus()) bringClipboard();
  } else if (msg.t === 'clipboard-busy') {
    if (!clipAnswer('busy', msg)) toast(ct('太快了，請等一秒再試'));
  } else if (msg.t === 'clipboard-set') {
    if (!clipAnswer('clipboard-set', msg)) toast(ct('已放到 Mac 的剪貼簿'));
  } else if (msg.t === 'focus') {
    // After a click: a text field has the focus, and the keyboard comes up (the hidden
    // field is already focused from the tap); out of one, it goes down again if it came
    // up by itself. Where that cannot happen, the keyboard button lights up instead.
    // Where the text cursor is: what the zoom aims at, rather than the tap.
    // At the start the capture core says where the focus is; nothing to open then.
    if (msg.initial) { focusWas = !!msg.editable;return; }
    const tappedField = tappedFieldNow(msg);
    focusWas = !!msg.editable;
    if (msg.editable && msg.caret && tappedField) {
      const c = { x: msg.caret[0] + msg.caret[2] / 2, y: msg.caret[1] + msg.caret[3] / 2, at: Date.now() };
      lastTap = c;
      if (keyboardOpen.value) { if (zoomTo) zoomTo = c;else keepInSight(c); }
    }
    // Only when the tap itself was on a text field: a field that already had the focus
    // (from before Remote, or a tap beside it) opens nothing and zooms nowhere.
    if (msg.editable && !keyboardOpen.value) {
      // Otherwise nothing lights up: a field keeping the focus while you tap elsewhere is
      // normal, and a light that stays on said nothing.
      if (tappedField && isTouch && autoKeyboard() && document.activeElement === typing.value) { keyboardOpen.value = true;autoOpened = true; }
      else if (!isTouch) keyHint.value = true;
    } else if (!msg.editable && autoOpened) { keyboardOpen.value = false;autoOpened = false; }
    else if (!msg.editable) keyHint.value = false;
  } else if (msg.t === 'shots') {
    shotsAsked = 0;
    // Not the window in front now: its live picture is what shows.
    for (const x of Array.isArray(msg.items) ? msg.items : []) if (x && typeof x.thumb === 'string' && x.id !== osLive.value?.id) { delete snaps[x.id];snaps[x.id] = x.thumb; }
    for (const k of Object.keys(snaps).slice(0, -8)) delete snaps[k];
  } else if (msg.t === 'config') {
    // A config says nothing of which picture it is (one before's may come late, and the canvas
    // still holds the picture before until a frame is drawn): what is shown shows with its first
    // frame drawn after its started (pictureDrawn), whatever the mode.
  } else if (msg.t === 'error' && msg.where === 'start' && !startError(msg)) {
    // A start since overtaken that failed: the newest goes now, or nothing is wanted any more.
  } else if (msg.t === 'error' && appMode.value === 'os' && msg.message === 'gone') {
    // Said, and the list asked for: the desk lets go of a window the list no longer has, and its
    // next window comes in front. Kept until then: a started of it, still coming, shows it.
    hasPicture.value = false;notice.value = ct('這個視窗已經關閉');list();goneShown(msg);
  } else if (msg.t === 'error' && msg.where === 'hello' && msg.message === 'busy') {
    // The Mac is still putting things back after the viewer before (its windows, its keys, its
    // lock) and did not take this one: said on the list of Macs, where the connection closing
    // next leaves the page, to be tried again by hand (never by itself). A Mac that says how
    // long that has gone on: past a minute it is stuck, not slow, and what to do at that Mac
    // is said, by its name.
    const secs = Number.isInteger(msg.for) && msg.for >= 0 ? msg.for : 0, m = lastMachine;
    busyMac.value = { id: m?.id, text: secs >= BUSY_STUCK
      ? ct('「{name}」上一次連線的收尾卡住了（已經 {n} 分鐘）。請到那台 Mac 上結束 Castpane 再打開，然後按「重試」；連得上就表示已經恢復。').replace('{name}', () => m?.name || 'Mac').replace('{n}', () => String(Math.max(1, Math.round(secs / 60))))
      : ct('這台 Mac 還在結束上一次的連線，請稍等一下再連一次。') };
  } else if (msg.t === 'error') {
    notice.value = msg.message === 'not-running' ? ct('Castpane 沒有在執行') : msg.where === 'host' ? ct('Castpane 沒有回應，請稍後再試') : msg.message === 'gone' ? ct('這個視窗已經關閉') : msg.message;
    if (msg.where === 'list') listAsked = 0;
    if (msg.where === 'start') list();
    goneShown(msg);
    // The window shown said gone by a start of it that failed (closed as it was started again),
    // while a window the person asked for is waited for: left at once, as one told closed is,
    // and that wait goes on.
    if (msg.where === 'start' && msg.message === 'gone' && appMode.value === 'app' && sameTarget(wanted, current.value) && askedNow()) leaveIfShown(current.value, true);
  } else if (msg.t === 'stopped' && (startsOut.length || nextStart || !wanted)) {
    // The picture before stopped, another being started (or none wanted): not one shown now.
    // Nothing is typed at it either: the one being started takes that once it has.
    started.value = null;
  } else if (msg.t === 'stopped' && appMode.value === 'os') {
    // On CastpaneOS's desk a window closed or put in the Dock only stops its own picture.
    current.value = null;hasPicture.value = false;osLive.value = null;list();
  } else if (msg.t === 'stopped' && !sameTarget(wanted, current.value)) {
    // Another window chosen since, still being made its shape (its start not sent yet): the stop
    // is of the picture before, which shows no more. Nothing is followed from it and nothing is
    // left for it: what was chosen stays chosen, and is shown when it has its shape. (Nothing
    // is typed at the picture that stopped meanwhile: it is not the one chosen.)
  } else if (msg.t === 'stopped') {
    // An app that opens with a window of its own first (Discord's updater) closes it for its
    // main one: the page follows the app to that window.
    // One closed (its last tab, say) goes back home when its app opens no other soon.
    const w = currentWindow.value || (msg.closed && current.value?.kind === 'window' ? current.value : null);
    const stopped = () => { notice.value = ct('畫面已停止：') + (msg.reason || ''); };
    // Not while a window the person asked for since this one was chosen is waited for (the
    // Trash's, a Dock folder's, an app's: that request stands, and nothing else is looked for
    // in its place), nor from the window opened as the Trash's (trashOnly).
    const asked = askedNow();
    const follow = appMode.value === 'app' && !!w?.bundle && !asked && !trashOnly(w);
    if (msg.closed && w) {
      // Said for a moment, then gone by itself (the wait for another window, then a few
      // seconds on the home, however the home is reached).
      const said = ct('這個視窗已經關閉');
      notice.value = said;
      // Nothing is typed or pressed at it from now on, while its last picture still shows (the
      // three seconds its app's next window is looked for) as after it.
      dead.value = { kind: 'window', id: w.id };
      setTimeout(() => { if (notice.value === said) notice.value = ''; }, 7000);
      // Its app's next window looked for, three seconds: the closed one is left however that
      // wait ends without one (launchGone).
      if (follow) { waitForWindow(w.bundle, w.id, () => leaveIfShown(w), '', 3);launchGone = w; }
      // The closed one is left at once: nothing of it stays to be pointed or typed at. The
      // wait under way (the Trash's window, say) goes on from the home, or from the desk.
      else leaveIfShown(w, asked);
    } else if (launchGone && launchGone.id === current.value?.id) {
      // Told closed already, its app's next window being looked for: that goes on as it is.
    } else if (follow) { notice.value = ct('正在打開…');waitForWindow(w.bundle, w.id, stopped); }
    else stopped();
  } else if (msg.t === 'closed' && msg.reason === 'replaced') {
    // Not made again by itself after this (the direct link closing next, say).
    replacedHere = true;error.value = ct('已在別的頁面打開遠端，這裡已中斷。');
  } else if (msg.t === 'closed' && msg.reason === 'ended on the Mac') {
    replacedHere = true;error.value = ct('這台 Mac 上停止了分享。');
  }
}

// A frame drawn. On CastpaneOS's desk the window in front shows once its own stream has started
// and drawn one: its config may have come before its started (then passed over while the
// window before's could still come), and a frame of this stream is what says it is there.
// Elsewhere too: a frame drawn of what is shown and wanted (the started before it was its own) is
// what puts its picture on show, not its config, which may come before any frame of it.
function pictureDrawn() {
  if (hasPicture.value || link?.waiting || !current.value || !sameTarget(current.value, wanted)) return;
  if (appMode.value === 'os' && (osWaitStart !== null || !osLive.value || current.value.kind !== 'window' || current.value.id !== osLive.value.id)) return;
  hasPicture.value = true;clearTimeout(noPicture);
  if (!startStuck.value && notice.value === ct('正在切換…')) notice.value = '';
}
// A start's error said (true), or let go (false: a start since overtaken). The Mac's "gone" for
// the start wanted now: the window is not gone back to when the connection is made again.
function startError(msg) {
  const f = startFailed(msg);
  if (f.mine && msg.message === 'gone') goneTarget = wanted && { kind: wanted.kind, id: wanted.id };
  return f.said;
}
// The windows by desktop. A capture core that does not say (an older build) lists them all.
const groups = computed(() => {
  // The whole screen: its displays only, unless Settings asks for the apps' windows too (the
  // apps have their own home).
  if (!deskWindows.value) { const screens = items.value.filter((w) => w.kind === 'display');return screens.length ? [{ key: 'screens', label: ct('整個螢幕'), order: -1, items: screens }] : []; }
  const all = items.value;
  if (!all.some((w) => w.kind === 'window' && w.desk !== undefined)) return all.length ? [{ key: 'all', label: '', items: all }] : [];
  const screens = all.filter((w) => w.kind === 'display');
  const displays = new Set(all.filter((w) => w.desk?.id).map((w) => w.desk.display));
  const byDesk = new Map();
  for (const w of all) {
    if (w.kind !== 'window') continue;
    const d = w.desk?.id ? w.desk : null, key = d ? 'd' + d.id : 'dock';
    if (!byDesk.has(key)) {
      const label = !d ? ct('Dock 裡') : d.fullscreen ? (w.app || ct('全螢幕')) + ' ' + ct('全螢幕') : (displays.size > 1 ? ct('螢幕') + ' ' + (d.display + 1) + ' · ' : '') + ct('桌面') + ' ' + d.number;
      byDesk.set(key, { key, label, current: !!d?.current, order: d ? d.display * 100 + (d.fullscreen ? 50 : d.number) : 9999, items: [] });
    }
    byDesk.get(key).items.push(w);
  }
  return [...(screens.length ? [{ key: 'screens', label: ct('整個螢幕'), order: -1, items: screens }] : []), ...[...byDesk.values()].sort((a, b) => a.order - b.order)];
});
const groupKey = ref('');
const shownItems = computed(() => (groups.value.find((g) => g.key === groupKey.value) || groups.value[0])?.items || []);
// Whichever holds what is shown, so the highlighted group matches the picture (opening,
// the whole screen is shown while the current desktop's tab used to be highlighted); the
// desktop shown now when nothing is shown yet.
watch(groups, (gs) => {
  if (gs.some((g) => g.key === groupKey.value)) return;
  const holding = current.value && gs.find((g) => g.items.some((w) => w.kind === current.value.kind && w.id === current.value.id));
  groupKey.value = (holding || gs.find((g) => g.current) || gs[0])?.key || '';
});
// On CastpaneOS's desk the windows not in front show the Mac's pictures large: as sharp as
// the largest it sends.
// One at a time: a list takes the Mac a while (a picture of each window), and asking again
// before it answers only made each one slower (6 seconds and it is asked anyway).
let listAsked = 0, listAgain = false;
function list() {
  // Asked while one is on its way (after closing a window, say): asked again once it answers,
  // so what changed meanwhile is not missed.
  if (!link) return;
  if (Date.now() - listAsked < 6000) { listAgain = true;return; }
  listAgain = false;
  listAsked = Date.now();
  link.send(appMode.value === 'os' ? { t: 'list', thumb: 800 } : { t: 'list' });
}
// Starts. The Mac answers each start once (started, or an error where 'start'), in the order it
// got them; a started names what it started, an error does not. The Mac also starts a picture
// again by itself (its window's cut changed, its display's size) with a started of its own.
// A Mac that numbers starts (its status says startNumbered) is sent a number with each (sn), gives it
// back in the answer, and says `own` on what it started by itself: an answer is then the start's
// of that number and no other's, and an own one is never an answer (the same window started again
// by the Mac while a start of it is on its way does not take that start's place, nor is that
// start's error then charged to the one chosen next). A Mac from before, or a way that drops the
// numbers, is paired as before: by the order, and by what a started names.
// startsOut: the starts sent on this connection whose answer has not come, oldest first. One not
// answered in START_LATE stays there (its answer still comes in its turn: a Mac busy making a
// window its shape takes a while), and only then may the next go. An answer is the oldest's, and
// only the answer of the last one sent shows anything: until then the Mac still has the ones after
// it to do (42, 43, 42 chosen quickly: the first 42's picture would be followed by 43's). A started
// of another picture than the oldest's is the Mac's own, not an answer. One chosen while one is on
// its way waits (nextStart, only the newest kept, dropped as soon as something else is chosen).
// wanted: what is to be shown now ({ kind, id }), null once left (the home, no window in front):
// a start answered after that is not shown, nor any picture of it (newPicture).
// The last one not answered in START_LATE: said, with a way to try again on a new connection (an
// answer that never comes leaves nothing on this one to pair the next answers by).
const START_LATE = 10000;
// startsLate: the last sent is past START_LATE (its answer still awaited): the next goes at once.
let startsOut = [], nextStart = null, wanted = null, startTimer = 0, startsLate = false;
// macStarts: the Mac numbers starts, learned on the way in use as macNumbered is. startNo: the
// last number given (never one again on this page, so an answer of a connection before is nobody's).
let macStarts = false, startNo = 0;
// Answers that do not say whose they are (a Mac from before, or a way that drops the numbers): a
// started that took off a start of the picture already shown may have been the Mac's own start
// again of that picture (it starts only what it shows again), and that start's own answer is
// then still to come, for about as long as a start takes (START_SPAN). owed: that start's
// picture, and until when. An error come by then while another
// picture's start is the oldest on its way may be either's: it is charged to neither (that
// start is in doubt, startTaken), and what tells is waited for: its own started, a second error,
// the Mac's list without its picture (gone, doubtSettled), or its time (START_LATE), past which
// it is said that a switch failed and whose could not be told, with "Try again" on this
// connection. The picture chosen is never said to be closed on an error that may be another's.
const START_SPAN = 15000;
let owed = null;
const startStuck = ref(false);
// takenOver: startStuck said for a picture the Mac turned to another by itself (startedOther), or
// for a start whose error could not be told from another's, not for a start never answered:
// "Try again" asks on this connection (retryStart).
let takenOver = false;
const unstick = () => { if (startStuck.value) { startStuck.value = false;notice.value = ''; } takenOver = false; };
const sameTarget = (a, b) => !!a && !!b && a.kind === b.kind && a.id === b.id;
function sendStart(msg) {
  // again: a start of the picture shown now (a setting changed, picked again), the only kind the
  // Mac's own start again of that picture can be taken for.
  const entry = { kind: msg.kind, id: msg.id, n: macStarts ? ++startNo : 0, again: sameTarget(msg, current.value) };
  startsOut.push(entry);clearTimeout(startTimer);startsLate = false;
  unstick();
  startTimer = setTimeout(() => {
    // In doubt to the end: the error that could not be told apart is taken as its answer (nothing
    // else came), and nothing more is awaited for it.
    const unsure = !!entry.doubt;
    startsOut = startsOut.filter((x) => !x.doubt);
    if (nextStart) { const m = nextStart;nextStart = null;sendStart(m);return; }
    if (unsure) {
      if (sameTarget(entry, wanted)) { takenOver = true;startStuck.value = true;notice.value = ct('Mac 回報有一次切換失敗，但分不出是不是這個畫面。按「重試」再開一次。'); }
      return;
    }
    startsLate = true;
    // The one wanted now still unanswered: said, rather than "switching" for ever.
    if (startsOut.at(-1) === entry && sameTarget(entry, wanted)) { startStuck.value = true;notice.value = ct('Mac 還沒回應這次切換。可以再等一下，或按「重試」重新連線。'); }
  }, START_LATE);
  link?.send(entry.n ? { ...msg, sn: entry.n } : msg);
}
// The oldest on its way answered: taken off, and the next goes if one waits and none is left on
// its way. { e: the start answered (null: none was on its way), last: it was the last sent }.
function startAnswer() {
  const e = startsOut.shift() || null;
  if (!e) return { e: null, last: true };
  if (startsOut.length) return { e, last: false };
  clearTimeout(startTimer);startsLate = false;
  unstick();
  if (nextStart) { const m = nextStart;nextStart = null;sendStart(m);return { e, last: false }; }
  return { e, last: true };
}
// Whose a started, or a start's error (failed), is.
// With a number: that start's, taken off with any sent before it (their answers, if they still
// come, are then nobody's); a number of no start on its way is nobody's (null: nothing is done).
// Said to be the Mac's own: not an answer ({ e: null }).
// With neither: as a Mac from before answers. A started of another picture than the oldest's on
// its way is the Mac's own; anything else is the oldest's. On the answer of a numbered start it
// also says the numbers are dropped on this way: none are sent until the Mac says so on it again.
function startTaken(msg, failed) {
  const n = Number.isInteger(msg.sn) && msg.sn > 0 ? msg.sn : 0;
  if (n) {
    const i = startsOut.findIndex((x) => x.n === n);
    if (i < 0) return null;
    startsOut.splice(0, i);
    return startAnswer();
  }
  if (msg.own === true) return { e: null, last: false };
  let head = startsOut[0];
  if (head?.n) macStarts = false;
  if (!failed) {
    // The oldest in doubt and this the picture of the next on its way: answers come in their
    // order, so the error was the oldest's, and this is the next one's.
    if (head?.doubt && !sameTarget(head, msg) && sameTarget(startsOut[1], msg)) { startsOut.shift();head = startsOut[0]; }
    if (head && !sameTarget(head, msg)) return { e: null, last: false };
    // Taken as the oldest's. Of the picture already shown, it may have been the Mac's own start
    // again of it, and that start's answer is then still to come (owed).
    if (head) owed = head.again ? { kind: head.kind, id: head.id, until: Date.now() + START_SPAN } : null;
    return startAnswer();
  }
  // An error while the answer of a start of another picture may still be owed: that one's, or
  // the oldest's on its way. Neither is charged ({ doubt }); a second one is the oldest's.
  if (head && !head.doubt && owed && Date.now() < owed.until && !sameTarget(owed, head)) {
    head.doubt = true;owed = null;
    return { e: null, last: false, doubt: true };
  }
  if (head) owed = null;
  return startAnswer();
}
// The start in doubt (`e`) whose picture the Mac's list no longer has: gone, as its own error
// would have said. Taken off as an answered one is; said when it is still what is wanted.
function doubtSettled(e) {
  const i = startsOut.indexOf(e);
  if (i < 0) return;
  startsOut.splice(0, i);
  const a = startAnswer();
  if (!(a.last && sameTarget(e, wanted))) return;
  dead.value = goneTarget = { kind: e.kind, id: e.id };
  if (appMode.value === 'os') hasPicture.value = false;
  notice.value = ct('這個視窗已經關閉');
}
// A started: true when it is to be shown (the last start's answer, of what is wanted now; or,
// nothing on its way, the Mac's own start again of what is wanted).
function startAnswered(msg) {
  const a = startTaken(msg, false);
  if (!a) return false;
  if (a.e) return a.last && !a.e.left && sameTarget(msg, wanted);
  if (!startsOut.length && sameTarget(msg, wanted)) { unstick();return true; }
  startedOther(msg);
  return false;
}
// An error of a start. { said: it is to be said (its start was the last sent, and what is wanted
// now; or it is no start's on its way, none is, and something is wanted), mine: it was that
// start's own }. The Mac's own start again failing while a start is on its way says nothing: that
// start's own answer follows.
function startFailed(msg) {
  const a = startTaken(msg, true);
  if (!a) return { said: false, mine: false };
  // Whose it is cannot be told: nothing is said, and the list is asked for (doubtSettled).
  if (a.doubt) { list();return { said: false, mine: false }; }
  if (a.e) { const now = a.last && sameTarget(a.e, wanted);return { said: now, mine: now }; }
  return { said: !startsOut.length && !!wanted, mine: false };
}
// The Mac started a picture other than the one wanted, by itself (a display started again after
// its size changed, late): its frames are not drawn as the one wanted. Nothing else on its way,
// the one wanted is asked for again (once in a while at most, never in a loop). Again within that
// while: not asked by itself a second time, but said, with "Try again" to ask for it by hand
// (the picture would else stay hidden with nothing said). One the Mac said is gone is not asked for.
let reaskedAt = -Infinity;
function startedOther(msg) {
  if (!wanted || sameTarget(msg, wanted)) return;
  // The Mac's picture is another now: nothing is typed at the one chosen until it is started again.
  started.value = null;
  if (!link?.waiting) { link?.newPicture?.(macWindows.value);hasPicture.value = false; }
  if (startsOut.length || nextStart || sameTarget(wanted, goneTarget)) return;
  if (Date.now() - reaskedAt < 30000) {
    takenOver = true;startStuck.value = true;notice.value = ct('Mac 把畫面換成別的了。按「重試」回到你選的畫面。');
    return;
  }
  reaskedAt = Date.now();
  show(items.value.find((x) => sameTarget(x, wanted)) || wanted);
}
// What is shown next (null: nothing). Another picture than the one shown: nothing of the one
// before is drawn from now on, however late it comes, until this one's started (newPicture).
function choose(t) {
  const other = !sameTarget(t, current.value);
  // Turned away from what was wanted: a start of it still on its way is answered for a picture
  // the page has stopped or will stop, not for the same window if it is chosen again.
  if (!sameTarget(t, wanted)) for (const e of startsOut) e.left = true;
  wanted = t ? { kind: t.kind, id: t.id } : null;
  // A start waiting for its turn of something chosen before: not sent at all now (44 chosen while
  // 43 waited behind 42: 43 is not started between them).
  if (!sameTarget(t, nextStart)) nextStart = null;
  if (other || !t) {
    link?.newPicture?.(macWindows.value);
    // Said of the choice before (the Mac had turned its picture to another): not of this one.
    if (takenOver) unstick();
  }
}
function show(w) {
  // What is started is the latest choice (a picture picked from the list, too). Started again
  // by what it is (its kind and id only), the choice keeps what else was known of it (its app).
  if (!(sameTarget(chosenRef.value, w) && !w.bundle)) chosenRef.value = chosenOf(w);
  const same = current.value?.kind === w.kind && current.value?.id === w.id;
  // Another picture than the one shown (or none was): what the Mac answered before is not this
  // one's answer, even of the same window (left and opened again, its window may be gone).
  if (!same) started.value = null;
  hasPicture.value = hasPicture.value && same;
  if (!same) zoomNative.value = false;
  choose(w);
  notice.value = ct('正在切換…');
  // The Mac's pointer in the picture only where it is what points (macPointer).
  // Zoomed in, as sharp as the device takes: native on a computer, 2560 on a phone or tablet.
  const resolution = zoomNative.value ? zoomTop() : resolutionNow(), quality = qualityNow();
  // Only values the server passes on (server/remote.js): a stale stored choice is left out.
  const msg = { t: 'start', kind: w.kind, id: w.id, ...(macPointer() ? {} : { cursor: false }), maxWidth: Object.hasOwn(RESOLUTION, resolution) ? RESOLUTION[resolution] : undefined, fps: prefs.fps === 30 ? 30 : 60, bitrate: Object.hasOwn(QUALITY, quality) ? QUALITY[quality] : undefined, ...(useHevc ? { codec: 'hevc' } : {}) };
  if (startsOut.length && !startsLate) nextStart = msg;else sendStart(msg);
  current.value = { kind: w.kind, id: w.id };
}
function showCurrent() {
  if (!showingChosen() || !current.value) return;
  // What is shown, started again with what changed (a setting, the codec): left out of the Mac's
  // list for a moment, it is still the one shown (its kind and id are all a start needs).
  const w = items.value.find((x) => sameTarget(x, current.value)) || { kind: current.value.kind, id: current.value.id };
  show(w);
}
function setPref(k, v) {
  if (v === 'auto') Object.assign(auto, autoStart(), { bad: 0, good: 0, upAfter: 30, cool: 0 });
  prefs[k] = v;localSet('castpane-remote-prefs', JSON.stringify(prefs));
  showCurrent();
}
function askPermissions() { link?.send({ t: 'permissions' }); }
// The Mac's tile shows it as last seen: the picture shown when leaving, or, left from the home
// (no picture), its screen as the home's list last showed it.
function saveShot() {
  try {
    const c = canvas.value;
    if (!c || !hasPicture.value || !current.value || !sameTarget(current.value, wanted) || appMode.value === 'home') {
      const d = items.value.find((x) => x.kind === 'display' && x.all) || items.value.find((x) => x.kind === 'display');
      if (typeof d?.thumb === 'string' && d.thumb.startsWith('data:image/jpeg;base64,')) { shots[machine] = d.thumb;localSet(shotKey(machine), d.thumb); }
      return;
    }
    const s = document.createElement('canvas');s.width = 320;s.height = Math.round(320 * c.height / c.width);s.getContext('2d').drawImage(c, 0, 0, s.width, s.height);shots[machine] = s.toDataURL('image/jpeg', 0.6);s.width = s.height = 0;localSet(shotKey(machine), shots[machine]);
  } catch {}
}
// What is asked about the Mac connected now (quit this app, go to its whole screen, which window
// is the Trash's) is asked of that connection and goes with it: closed when it ends, whether up
// or still waiting its turn behind another, and a button of it pressed all the same does
// nothing. Left up, it would act on what is connected when it is pressed at last:
// another Mac (its app of that name quit), or this one again, where going to the whole screen
// from a dialog of before has the Trash's window forgotten as the Trash's, and another Finder
// window taken in its place when it closes.
let opDialogs = new Set();
function opDialog(params) {
  const mine = opDialogs;
  const d = f7.dialog.create({ ...params, on: { closed: () => mine.delete(d) }, buttons: params.buttons.map((b) => (b.onClick ? { ...b, onClick: () => { if (mine === opDialogs && link) b.onClick(); } } : b)) });
  mine.add(d);d.open();
}
// What one connection has on its way (a paste, a window being opened or made its shape, their
// timers) ends with it: none of it reaches the next one, on this Mac or another.
function endOps() {
  pick++;chosenRef.value = null;linkOpen = false;
  // Its dialogs too, at once (none left to be pressed while it fades), and the menu of an app in
  // its Dock (a new window, quit: of that Mac's app).
  const asked = opDialogs;opDialogs = new Set();for (const d of asked) d.close?.(false);dockMenu.value = null;
  clipPending?.settle('closed');clipOut = [];clipDialog?.close?.();clipDialog = null;
  macNumbered = false;macWideShots = false;numbersSeen = false;macStarts = false;
  endGesture();composing = null;macCopied = false;macPasted = 0;
  // What was typed or held for this connection: none of it reaches the next (a key let go on
  // another Mac, a draft sent there).
  held.clear();sentDown.clear();compose.value = false;composeText.value = '';
  // The fingers on its picture too: one whose lift never came (the picture taken away under it)
  // is not counted on the next connection, where it would make every touch a second finger.
  touches.clear();gesture = null;clearTimeout(longTimer);
  fitWait?.cancel();fitOut = [];fitUnsure.clear();
  clearTimeout(startTimer);startsOut = [];startsLate = false;nextStart = null;wanted = null;startStuck.value = false;takenOver = false;goneTarget = null;dead.value = null;owed = null;pictureWatch = null;
  clearTimeout(fitTimer);clearTimeout(noPicture);clearTimeout(osFitTimer);
  stopLaunch();
}
// byHide: let go because the page went out of sight (hideGen counts that), not a choice.
function disconnect(byHide = false) {
  // A connect still waiting for its pass opens nothing now.
  if (byHide !== true) connectGen++;
  const open = streaming.value || !!link;
  // The tile's picture taken while what is shown is still known (endOps lets go of it).
  if (open) saveShot();
  endOps();
  if (!open) return;
  // Keys and buttons still down by what reached the Mac let go first, then the picture stopped, by
  // the way that still carries (remoteStream's finish); a Mac from before without it: as before.
  try { if (link?.finish) link.finish();else link?.send({ t: 'stop' }); } catch {}
  if (document.fullscreenElement) document.exitFullscreen();
  closeWindowViews();quitWatch = null;
  link?.close();link = null;streaming.value = false;keyboardOpen.value = false;settingsOpen.value = false;menuOpen.value = false;held.clear();panel.value = false;compose.value = false;composeText.value = '';clipOpen.value = false;sentDown.clear();
}
// The direct link's setting changed while connected (Settings is another tab): connected again
// at once, on the same Mac and screen or window, so it takes effect now.
watch(directMode, () => {
  if (!streaming.value || !lastMachine) return;
  const m = lastMachine, back = backOf();
  disconnect();connect(m, false, back, false, true);
});
const headCollapsed = ref(localGet('castpane-remote-head') === 'folded');
// Held sideways with the keyboard up there is little height left: the bar of windows folds
// away for that time, or the picture has almost none.
const keyboardSideways = ref(false), headFolded = computed(() => headCollapsed.value || keyboardSideways.value);
// A computer's whole screen: its list at the right, under the bar (its height followed).
// Shown as a column beside the picture; or, set to fold by itself, at the edge over the picture
// and out while the mouse is on it; folded by its button, a handle at the edge brings it back.
const railShown = computed(() => !isTouch && appMode.value === 'desktop' && (railAuto.value || !headFolded.value));
const rail = computed(() => railShown.value && !railAuto.value);
// Out after a moment on it, so a pass to a window's scroll bar at the edge leaves it in.
const railHover = ref(false);
let railTimer = 0;
function railEnter() { clearTimeout(railTimer);railTimer = setTimeout(() => { railHover.value = true; }, 180); }
function railLeave() { clearTimeout(railTimer);railHover.value = false; }
// (Watched once mounted: what it reads is set up further on.)
onMounted(() => watch(railShown, (on) => { if (!on) railLeave(); }));
onBeforeUnmount(() => clearTimeout(railTimer));
const headEl = ref(null), headH = ref(48);
let headSized = null;
watch(headEl, (el) => { headSized?.disconnect();headSized = null;if (el && typeof ResizeObserver !== 'undefined') { headSized = new ResizeObserver(() => { headH.value = el.offsetHeight; });headSized.observe(el); } });
onBeforeUnmount(() => headSized?.disconnect());
function toggleHead() { headCollapsed.value = !headCollapsed.value;localSet('castpane-remote-head', headCollapsed.value ? 'folded' : 'open');menuOpen.value = false;settingsOpen.value = false; }
const MODES = [{ id: 'direct', label: '直接點', icon: 'hand_draw' }, { id: 'trackpad', label: '觸控板', icon: 'rectangle_on_rectangle' }, { id: 'pointer', label: '游標', icon: 'cursor_rays' }];
// The Mac's pointer is drawn in the picture only where it is what points: a trackpad or the
// pointer on a ring, by touch. A computer's page has its own mouse pointer, and a direct touch
// points where the finger is: there it is left out.
const macPointer = () => isTouch && (mode.value === 'trackpad' || mode.value === 'pointer');
function setMode(m) {
  const had = macPointer();
  mode.value = m;localSet('castpane-remote-mode', m);
  // Its picture started again, with or without the pointer, when that changes.
  if (had !== macPointer() && current.value) showCurrent();
}
function toggleMode() { setMode(mode.value === 'trackpad' ? 'direct' : 'trackpad'); }

// ---- pointer ----
const touches = new Map();
// Pinching zooms the picture here, on the device, and two fingers then move it around
// (a desktop is small on a phone); at full size two fingers scroll the Mac.
const view = reactive({ z: 1, x: 0, y: 0 });
function resetView() { view.z = 1;view.x = 0;view.y = 0; }
// Zoomed in or out by the page (a text field, the keyboard, 1×, a size picked): eased in a
// moment, not jumped; under a finger it follows at once.
const smoothZoom = ref(false);
// Zoomed in for a moment on a picture smaller than native: the Mac sends it at native size
// from then on (until another window or screen is picked), so zooming shows real detail.
let zoomSettle = 0;
watch(() => view.z > 1.2, (zoomed) => {
  clearTimeout(zoomSettle);
  if (zoomed && !zoomNative.value && STEPS.indexOf(resolutionNow()) < STEPS.indexOf(zoomTop())) zoomSettle = setTimeout(() => { if (view.z > 1.2 && streaming.value) { zoomNative.value = true;showCurrent(); } }, 400);
});
onBeforeUnmount(() => clearTimeout(zoomSettle));
// About 900 Mac pixels across the phone: a text field and its line are readable. Counted
// from the size the picture is drawn at, which sideways with the keyboard up is set by the
// little height left: the same zoom there made it smaller than before.
function readableZoom() {
  const a = area.value, c = canvas.value;if (!a || !c) return 1;
  const r = a.getBoundingClientRect(), vw = c.width || 1, vh = c.height || 1;
  return (r.width / Math.max(1, Math.min(vw, 900))) / Math.max(1e-6, Math.min(r.width / vw, r.height / vh));
}
const maxZoom = () => Math.max(5, readableZoom());
function clampView() {
  const r = area.value.getBoundingClientRect();
  view.z = Math.min(maxZoom(), Math.max(1, view.z));
  // Kept to the picture itself, not the bars beside it: a zoomed picture that ends inside
  // the area (it grew taller when the keyboard went down) showed a black band there.
  const c = canvas.value, vw = c?.width || 1, vh = c?.height || 1, fit = Math.min(r.width / vw, r.height / vh);
  const pw = vw * fit * view.z, ph = vh * fit * view.z, ox = (r.width - vw * fit) / 2 * view.z, oy = (r.height - vh * fit) / 2 * view.z;
  const keep = (at, size, pic, off) => (pic >= size ? Math.min(-off, Math.max(size - pic - off, at)) : (size - pic) / 2 - off);
  view.x = keep(view.x, r.width, pw, ox);view.y = keep(view.y, r.height, ph, oy);
  if (view.z < 1.02) resetView();
}
// The area grows and shrinks (the keyboard, the pencil's field, the clipboard's row) while the
// picture is zoomed: kept inside it, or it was left out of sight, all black.
if (typeof ResizeObserver !== 'undefined') {
  const sized = new ResizeObserver(() => { if (view.z > 1 && area.value) clampView();refitSoon(); });
  watch(area, (el, old) => { if (old) sized.unobserve(old);if (el) sized.observe(el); });
  onBeforeUnmount(() => sized.disconnect());
}
function twoFingers() {
  const [a, b] = [...touches.values()];
  return { d: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
}
let probeN = 0, probeAnswer = null, autoOpened = false;
// A tap on a text field brings the keyboard up by itself, except on the whole screen, where a
// tap is often only to point or pick: there the keyboard button brings it.
const autoKeyboard = () => appMode.value !== 'desktop';
let pending = null, raf = 0, cursor = { x: 0.5, y: 0.5 }, gesture = null, longTimer = 0;
const mods = () => [...held];
// A move still waiting for the next frame goes now: before a button is let go, it must arrive first.
function flushMove() { if (raf) { cancelAnimationFrame(raf);raf = 0; } if (pending) { link?.send({ t: 'move', x: pending.x, y: pending.y });pending = null; } }
function sendMove(p) { pending = p;if (!raf) raf = requestAnimationFrame(() => { raf = 0;if (pending) link?.send({ t: 'move', x: pending.x, y: pending.y });pending = null; }); }
// With the phone's keyboard up, the stage fits what is left above it, and the text
// field just tapped is zoomed in and brought to the middle; the keyboard down, the
// picture stays zoomed where it is.
const stageBox = ref(null);
let lastTap = null, zoomTo = null, settle = 0;
// Zoomed once, to the field whose tap opened the keyboard, after the keyboard has
// finished coming up; later taps while it is up do not move the picture (a
// tap elsewhere zoomed to that place instead).
// On an iPhone the bar above the keyboard (the input method's candidates, ⌃ ⌄ ✓) can float
// over the bottom of what visualViewport reports, and hid the row of keys; the page cannot turn
// that bar off, so the row then sits above it. At other times the height already ends above
// the bar, and the same room left a gap that took the picture's place. Measured on an
// iPhone, the share of the screen covered: upright 36% with the bar over it, 45%
// without; sideways 53% and 68%. The lines are halfway; other keyboards may differ.
const keyboardBarOver = typeof navigator !== 'undefined' && /iPhone/.test(navigator.userAgent || '');
function barOverViewport(height, tall) {
  const covered = (window.innerHeight - height) / (tall ? Math.max(screen.width, screen.height) : Math.min(screen.width, screen.height));
  return covered < (tall ? 0.41 : 0.61);
}
// The menu ends above the bottom of what is showing and scrolls: held sideways it did not
// fit, and what was below the screen could not be reached.
const menuEl = ref(null), menuMax = ref(0);
function fitMenu() {
  nextTick(() => {
    const m = menuEl.value, stage = m?.closest('.remote-stage');if (!m || !stage) return;
    menuMax.value = Math.max(120, Math.floor(stage.getBoundingClientRect().bottom - m.getBoundingClientRect().top - 8));
  });
}
watch([menuOpen, headFolded, stageBox], fitMenu);
if (typeof window !== 'undefined') { window.addEventListener('resize', fitMenu);onBeforeUnmount(() => window.removeEventListener('resize', fitMenu)); }
// iOS can take the keyboard away with nothing to say so but the height coming back (a
// screenshot does), the field keeping its focus. Counted as closed once it has stayed away,
// not during a turn of the phone.
let wasCovered = false, goneCheck = 0;
function keyboardGone() {
  clearTimeout(goneCheck);
  goneCheck = setTimeout(() => {
    const vv = window.visualViewport;
    if (!keyboardOpen.value || viewportBroken(vv) || window.innerHeight - vv.height > 80) return;
    typing.value?.blur();keyboardOpen.value = false;
  }, 400);
}
onBeforeUnmount(() => clearTimeout(goneCheck));
function fitViewport() {
  const vv = window.visualViewport;
  if (!vv || !isTouch) return;
  // A viewport that reports no height (visibleHeight.js) sends nothing when the keyboard
  // moves either: with it open, what is left is estimated. The keyboard took 44% of the
  // screen on one iPhone; other keyboards may differ.
  const broken = viewportBroken(vv), tall = window.innerHeight >= window.innerWidth;
  const height = !broken ? vv.height : keyboardOpen.value ? window.innerHeight - Math.round((tall ? Math.max(screen.width, screen.height) : Math.min(screen.width, screen.height)) * 0.44) : window.innerHeight;
  const covered = window.innerHeight - height > 80;
  kbShown.value = broken ? keyboardOpen.value : covered;
  if (wasCovered && !covered && !broken) keyboardGone();
  wasCovered = covered;
  keyboardSideways.value = covered && window.innerWidth > window.innerHeight;
  stageBox.value = covered ? { top: (broken ? 0 : vv.offsetTop) + 'px', height: height + 'px', bottom: 'auto', ...(keyboardBarOver ? { paddingBottom: barOverViewport(height, tall) ? 'calc(env(safe-area-inset-bottom) + 42px)' : '0px' } : {}) } : null;
  clearTimeout(settle);
  // Already zoomed in, the picture moves only if the cursor is out of sight, rather than
  // jumping to a new place each time the keyboard comes up.
  if (covered && zoomTo) settle = setTimeout(() => { if (zoomTo && keyboardOpen.value) { if (view.z > 1.2) keepInSight(zoomTo);else focusOn(zoomTo);zoomTo = null; } }, 250);
}
// A point of the picture (0…1) in the area's own pixels, before any zoom.
function areaPoint(p) {
  const a = area.value, c = canvas.value;if (!a || !c) return null;
  const r = a.getBoundingClientRect(), vw = c.width || 1, vh = c.height || 1;
  const scale = Math.min(r.width / vw, r.height / vh), pw = vw * scale, ph = vh * scale;
  return { r, vw, px: (r.width - pw) / 2 + p.x * pw, py: (r.height - ph) / 2 + p.y * ph };
}
// The text cursor kept in sight while typing: moved back to the middle when it
// leaves the part shown (zoom by the cursor).
function keepInSight(p) {
  smoothZoom.value = true;
  const at = areaPoint(p);if (!at || view.z <= 1) return;
  const sx = view.x + view.z * at.px, sy = view.y + view.z * at.py, m = 40;
  if (sx >= m && sx <= at.r.width - m && sy >= m && sy <= at.r.height - m) return;
  view.x = at.r.width / 2 - view.z * at.px;view.y = at.r.height * 0.45 - view.z * at.py;clampView();
}
// Puts a point of the picture (0…1) in the middle of the area, zoomed so text reads.
function focusOn(p) {
  smoothZoom.value = true;
  const at = areaPoint(p);if (!at) return;
  const { r, px, py } = at;
  view.z = Math.max(view.z, 1.5, readableZoom());
  view.x = r.width / 2 - view.z * px;view.y = r.height * 0.45 - view.z * py;
  clampView();
}
watch(keyboardOpen, (open) => {
  // An app's window made this device's shape is made the shape left above the
  // keyboard instead (refitSoon), its text the size it was: zooming in as well came in two
  // steps, the second when the window's new picture arrived, and stayed when the keyboard went.
  if (appMode.value === 'app' && fitSize) { zoomTo = null;smoothZoom.value = true;resetView();nextTick(fitViewport);return; }
  // No keyboard came up over the page (a hardware keyboard): nothing waits to zoom.
  if (open) { zoomTo = lastTap && Date.now() - lastTap.at < 5000 ? { ...lastTap } : null;nextTick(fitViewport);setTimeout(() => { if (!stageBox.value) zoomTo = null; }, 1500); }
  // The keyboard down, the zoom stays and the cursor's line where it was: going back to the
  // whole picture lost the place just read. Two fingers or 1× go back.
  else { zoomTo = null;if (appMode.value === 'os') { smoothZoom.value = true;resetView(); } nextTick(fitViewport); }
});
if (typeof window !== 'undefined' && window.visualViewport) {
  window.visualViewport.addEventListener('resize', fitViewport);
  window.visualViewport.addEventListener('scroll', fitViewport);
  onBeforeUnmount(() => { window.visualViewport.removeEventListener('resize', fitViewport);window.visualViewport.removeEventListener('scroll', fitViewport); });
}
// The pointer and its ring, in the area's pixels; the ring sits below the pointer, or
// above it near the bottom edge.
const ring = reactive({ active: false, holding: false, dragging: false });
let ringSide = 'below';
const cursorTick = ref(0);
// The area's size: the ring is placed again when it changes (the keyboard going away
// left it above the pointer).
const areaSize = ref('');
let areaWatch = null;
watch(area, (el) => {
  areaWatch?.disconnect();areaWatch = null;
  if (el && typeof ResizeObserver === 'function') { areaWatch = new ResizeObserver(() => { const r = el.getBoundingClientRect();areaSize.value = r.width + 'x' + r.height; });areaWatch.observe(el); }
});
onBeforeUnmount(() => areaWatch?.disconnect());
const handle = computed(() => {
  // Read for the computed to follow them (Vue tracks what it reads).
  // oxlint-disable-next-line no-unused-expressions
  cursorTick.value;view.x;view.y;view.z;areaSize.value;
  const at = area.value && canvas.value ? areaPoint(cursor) : null;if (!at) return null;
  const cx = view.x + view.z * at.px, cy = view.y + view.z * at.py;
  // Where the finger took it, while that is still where the pointer is: the pointer stops at
  // the picture's edge and the ring goes on into the black around it, so the finger is not
  // stopped by the edge (the Dock, a corner). Anything else moving the pointer drops it.
  const free = ringFree.value;
  if (free && free.key === ringKey()) return { cx, cy, rx: free.x, ry: free.y };
  // Below the pointer when there is room, above it near the bottom; never switched while
  // the ring is being dragged, so the finger stays on it.
  if (!ringPress) ringSide = cy + RING_GAP + RING_R <= at.r.height ? 'below' : 'above';
  return { cx, cy, rx: Math.min(at.r.width - RING_R, Math.max(RING_R, cx)), ry: ringSide === 'below' ? Math.min(at.r.height - RING_R, cy + RING_GAP) : Math.max(RING_R, cy - RING_GAP) };
});
const RING_R = 34, RING_GAP = 92;
const ringFree = shallowRef(null);
const ringKey = () => [cursor.x, cursor.y, view.x, view.y, view.z, areaSize.value, canvas.value?.width, canvas.value?.height].join();
function moveCursor(p) { cursor = { x: Math.min(1, Math.max(0, p.x)), y: Math.min(1, Math.max(0, p.y)) };cursorTick.value++; }
let ringPress = null, ringTapped = null;
// The ring, as a trackpad's tap and drag: a tap clicks, two taps double-click, and a second
// press held after a tap drags with the left button down; held still, it right-clicks at once.
function ringDown(e) {
  if (!link) return;
  try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
  const now = performance.now(), h = handle.value;
  const second = !!ringTapped && now - ringTapped.t < 350 && Math.hypot(e.clientX - ringTapped.x, e.clientY - ringTapped.y) < 40;
  ringTapped = null;
  ringPress = { x: e.clientX, y: e.clientY, t: now, moved: 0, second, rx: h?.rx ?? 0, ry: h?.ry ?? 0, ux: h?.rx ?? 0, uy: h?.ry ?? 0, ox: h ? h.cx - h.rx : 0, oy: h ? h.cy - h.ry : 0, from: { ...cursor }, off: !live.value };
  ring.active = true;
  probeAnswer = null;link.send({ t: 'probe', x: cursor.x, y: cursor.y, n: ++probeN });
  clearTimeout(longTimer);
  if (!second) longTimer = setTimeout(() => { if (ringPress && ringPress.moved < 8 && !ringPress.done && !ringPress.off) { ringPress.done = true;ring.holding = true;click(cursor, 1);setTimeout(() => { ring.holding = false; }, 250); } }, 450);
}
function ringMove(e) {
  // Pressed with no picture to take it (off): nothing of it until lifted, as a finger's (down).
  if (!ringPress || ringPress.off) return;
  const dx = e.clientX - ringPress.x, dy = e.clientY - ringPress.y;ringPress.x = e.clientX;ringPress.y = e.clientY;
  ringPress.moved += Math.abs(dx) + Math.abs(dy);
  const at = areaPoint(cursor);if (!at) return;
  const c = canvas.value, vw = c.width || 1, vh = c.height || 1, scale = Math.min(at.r.width / vw, at.r.height / vh);
  // The pointer keeps the place it had from the finger when pressed, stopping at the
  // picture's edge; the ring follows the finger, kept inside the area (where the picture
  // reaches the area's edge, the finger past it still takes the pointer to that edge).
  ringPress.ux += dx;ringPress.uy += dy;
  ringPress.rx = Math.min(at.r.width - RING_R, Math.max(RING_R, ringPress.ux));
  ringPress.ry = Math.min(at.r.height - RING_R, Math.max(RING_R, ringPress.uy));
  const pw = vw * scale, ph = vh * scale, px = ringPress.ux + ringPress.ox, py = ringPress.uy + ringPress.oy;
  moveCursor({ x: ((px - view.x) / view.z - (at.r.width - pw) / 2) / pw, y: ((py - view.y) / view.z - (at.r.height - ph) / 2) / ph });
  ringFree.value = { x: ringPress.rx, y: ringPress.ry, key: ringKey() };
  // A second press dragged: the left button down once the pointer has left the place of the
  // tap before (the Mac takes a press within 6 points of it as the second click of a
  // double-click; 16 of the picture's pixels are 8 points even at twice the Mac's points).
  if (ringPress.second && !ring.dragging && !ringPress.done && Math.hypot((cursor.x - ringPress.from.x) * vw, (cursor.y - ringPress.from.y) * vh) >= 16) {
    ring.dragging = true;ring.holding = true;flushMove();link?.send({ t: 'button', b: 0, down: true, x: cursor.x, y: cursor.y });
  }
  sendMove(cursor);
}
function ringUp() {
  if (!ringPress) return;
  clearTimeout(longTimer);
  const press = ringPress;ringPress = null;ring.active = false;
  if (ring.dragging) { ring.dragging = false;ring.holding = false;flushMove();link?.send({ t: 'button', b: 0, down: false, x: cursor.x, y: cursor.y });return; }
  if (press.done || press.off) return;
  // A second press let go where it was, however long held: the second click.
  if (press.moved < 8 && (press.second || performance.now() - press.t < 450)) {
    ringTapped = { t: performance.now(), x: press.x, y: press.y };
    click(cursor, 0);
    if (probeAnswer?.n === probeN && probeAnswer.editable && !keyboardOpen.value && autoKeyboard()) keyboardOpen.value = true;
    if (keyboardOpen.value) askKeyboard();
    else if (document.activeElement !== typing.value) typing.value?.focus({ preventScroll: true });
  }
}
function click(p, b = 0) {
  if (b === 0) lastTap = { x: p.x, y: p.y, at: Date.now() }; link?.send({ t: 'move', x: p.x, y: p.y });link?.send({ t: 'button', b, down: true, x: p.x, y: p.y });link?.send({ t: 'button', b, down: false, x: p.x, y: p.y });releaseMods(); }
const pixelScale = () => { const r = canvas.value.getBoundingClientRect();return (canvas.value.width || 1) / Math.max(1, r.width); };

function down(e) {
  // A finger on the picture moves it itself: no easing behind it.
  smoothZoom.value = false;
  if (!link || settingsOpen.value || menuOpen.value || sizeOpen.value) { settingsOpen.value = false;menuOpen.value = false;sizeOpen.value = false;return; }
  // A button over the picture (asking for the permission) keeps its own tap.
  if (e.target.closest?.('button')) return;
  try { area.value.setPointerCapture?.(e.pointerId); } catch {}
  if (edgeDown(e)) return;
  const p = toPicture(canvas.value, e.clientX, e.clientY);
  if (e.pointerType === 'mouse') {
    if (!p.inside) return;
    link.send({ t: 'move', x: p.x, y: p.y });
    link.send({ t: 'button', b: e.button === 2 ? 1 : e.button === 1 ? 2 : 0, down: true, x: p.x, y: p.y });
    typing.value?.focus({ preventScroll: true });
    return;
  }
  touches.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t: performance.now() });
  if (touches.size === 1) {
    // Ask now whether a text field is under the finger: by the time it lifts the answer
    // is here, and the keyboard can open in the tap itself (iOS allows no other time).
    probeAnswer = null;
    if (isTouch && mode.value !== 'pointer') { const at = mode.value === 'trackpad' ? cursor : p;link.send({ t: 'probe', x: at.x, y: at.y, n: ++probeN }); }
    // off: put down with no picture to take it (one still being opened, a screen not started).
    // It clicks, scrolls and moves nothing until lifted, though the picture has started by
    // then: where it pressed was no place of that picture.
    gesture = { kind: 'tap', moved: 0, off: !live.value };
    clearTimeout(longTimer);
    if (mode.value === 'direct') longTimer = setTimeout(() => { if (gesture?.kind === 'tap' && gesture.moved < 10) { if (!gesture.off) click(p, 1);gesture = { kind: 'done', off: gesture.off }; } }, 550);
  } else if (touches.size === 2) { gesture = { kind: 'two', moved: 0, t: performance.now(), off: gesture?.off || !live.value };clearTimeout(longTimer); }
}
function move(e) {
  if (edge?.id === e.pointerId) return;
  if (!link) return;
  if (e.pointerType === 'mouse') {
    const { clientX, clientY, buttons } = e, send = () => { const p = toPicture(canvas.value, clientX, clientY);if (p.inside || buttons) sendMove(p); };
    // The picture moves first: where the pointer falls in it depends on where it now is.
    if (followPointer(clientX, clientY)) nextTick(() => { if (link) send(); });else send();
    return;
  }
  const t = touches.get(e.pointerId);if (!t) return;
  const dx = e.clientX - t.x, dy = e.clientY - t.y;t.x = e.clientX;t.y = e.clientY;
  if (!gesture || gesture.off) return;
  gesture.moved += Math.abs(dx) + Math.abs(dy);
  const scale = pixelScale();
  if (touches.size >= 2) {
    const now = twoFingers(), r = area.value.getBoundingClientRect();
    if (!gesture.pinch) gesture.pinch = { d0: now.d, cx0: now.cx, cy0: now.cy, d: now.d, cx: now.cx, cy: now.cy };
    const last = gesture.pinch;
    // Which it is shows once the fingers have moved: apart or together zooms, both the
    // same way scrolls (or moves a zoomed picture).
    if (!['zoom', 'pan', 'scroll2'].includes(gesture.kind)) {
      const spread = Math.abs(now.d - last.d0), travel = Math.hypot(now.cx - last.cx0, now.cy - last.cy0);
      // On CastpaneOS's desk no zoom (it has no 1× to go back) but while typing: two fingers scroll the Mac.
      if (spread > 24 && spread > travel && (appMode.value !== 'os' || osTyping.value)) gesture.kind = 'zoom';
      else if (travel > 16) {
        gesture.kind = 'scroll2';
        // One axis for the whole scroll, the one it started along, as a Mac trackpad
        // does: a slightly slanted two-finger drag used to scroll nothing in many apps.
        gesture.axis = Math.abs(now.cx - last.cx0) > Math.abs(now.cy - last.cy0) ? 'x' : 'y';
      }
    }
    if (gesture.kind === 'zoom' || gesture.kind === 'pan') {
      const z = view.z, nz = Math.min(maxZoom(), Math.max(1, z * (gesture.kind === 'zoom' ? now.d / Math.max(1, last.d) : 1)));
      const ox = now.cx - r.left, oy = now.cy - r.top;
      view.x = ox - (ox - view.x) * (nz / z) + (now.cx - last.cx);view.y = oy - (oy - view.y) * (nz / z) + (now.cy - last.cy);view.z = nz;
      clampView();
    } else if (gesture.kind === 'scroll2') {
      const at = mode.value === 'trackpad' ? cursor : toPicture(canvas.value, now.cx, now.cy);
      const sx = gesture.axis === 'y' ? 0 : -(now.cx - last.cx) * scale, sy = gesture.axis === 'x' ? 0 : -(now.cy - last.cy) * scale;
      link.send({ t: 'scroll', dx: sx, dy: sy, x: at.x, y: at.y });
    }
    gesture.pinch = { ...last, d: now.d, cx: now.cx, cy: now.cy };
    clearTimeout(longTimer);
  } else if (mode.value !== 'trackpad' && view.z > 1 && gesture.moved > 10 && gesture.kind !== 'done') {
    // Zoomed in, one finger moves the picture around; two fingers scroll the Mac.
    gesture.kind = 'pan1';
    view.x += dx;view.y += dy;clampView();
    clearTimeout(longTimer);
  } else if (mode.value !== 'trackpad' && gesture.moved > 10 && gesture.kind !== 'done') {
    // One finger dragged in direct mode scrolls, as on an iPhone.
    if (gesture.kind === 'tap') { gesture.kind = 'scroll';gesture.axis = Math.abs(e.clientX - t.sx) > Math.abs(e.clientY - t.sy) ? 'x' : 'y'; }
    const at = toPicture(canvas.value, t.sx, t.sy);
    link.send({ t: 'scroll', dx: gesture.axis === 'y' ? 0 : -dx * scale, dy: gesture.axis === 'x' ? 0 : -dy * scale, x: at.x, y: at.y });
    clearTimeout(longTimer);
  } else if (mode.value === 'trackpad' && gesture.moved > 3 && gesture.kind !== 'done') {
    gesture.kind = 'pad';
    const r = canvas.value.getBoundingClientRect();
    moveCursor({ x: cursor.x + dx * 1.6 / r.width, y: cursor.y + dy * 1.6 / r.height });
    sendMove(cursor);
  }
}
function up(e) {
  if (edge?.id === e.pointerId) return edgeUp(e);
  if (!link) return;
  if (e.pointerType === 'mouse') { const p = toPicture(canvas.value, e.clientX, e.clientY);link.send({ t: 'button', b: e.button === 2 ? 1 : e.button === 1 ? 2 : 0, down: false, x: p.x, y: p.y });return; }
  const t = touches.get(e.pointerId);touches.delete(e.pointerId);clearTimeout(longTimer);
  if (!t || !gesture) return;
  if (gesture.off) { if (touches.size === 0) gesture = null;return; }
  const quick = performance.now() - t.t < 350;
  if (gesture.kind === 'two' && quick && touches.size === 0) { click(mode.value !== 'direct' ? cursor : toPicture(canvas.value, t.sx, t.sy), 1);gesture = null;return; }
  if (gesture.kind === 'tap' && quick && gesture.moved < 10 && touches.size === 0) {
    const p = mode.value === 'trackpad' ? cursor : toPicture(canvas.value, t.sx, t.sy);
    // The black bars around the picture are not the Mac: a tap there clicks nothing
    // (it used to land on the picture's edge).
    if (mode.value !== 'trackpad' && !p.inside) { gesture = null;return; }
    // Pointer mode: a tap elsewhere only brings the pointer there; the ring clicks.
    if (mode.value === 'pointer') { moveCursor(p);sendMove(cursor);gesture = null;return; }
    if (mode.value === 'direct') cursor = p;
    click(p, 0);
    if (probeAnswer?.n === probeN && probeAnswer.editable && !keyboardOpen.value && autoKeyboard()) keyboardOpen.value = true;
    // The hidden field takes the focus in the tap itself, with no keyboard (inputmode
    // none): when the Mac's answer comes a moment later, switching it to text brings
    // the keyboard up, which iOS would not do for a focus outside a tap.
    if (isTouch && keyboardOpen.value) askKeyboard();
    else if (isTouch && document.activeElement !== typing.value) typing.value?.focus({ preventScroll: true });
  }
  // The finger left over from a pinch or a two-finger move does nothing until lifted.
  if (touches.size === 1 && ['two', 'zoom', 'pan', 'scroll2'].includes(gesture.kind)) gesture = { kind: 'done', moved: 0 };
  if (touches.size === 0) gesture = null;
}
function cancel(e) { if (edge?.id === e.pointerId) edge = null;touches.delete(e.pointerId);clearTimeout(longTimer);if (!touches.size) gesture = null; }
// A computer has no two fingers to pinch with: a trackpad's pinch (a wheel with Ctrl to
// most browsers, gesture events to Safari), Ctrl or ⌘ with a mouse wheel, or the sizes in
// the bar zoom instead (the phone's sit in its menu). A plain wheel keeps scrolling the Mac, so the picture follows the
// pointer to reach the rest of it.
function zoomAt(z, clientX, clientY) {
  const r = area.value?.getBoundingClientRect();if (!r) return;
  const nz = Math.min(5, Math.max(1, z)), ox = clientX - r.left, oy = clientY - r.top;
  view.x = ox - (ox - view.x) * (nz / view.z);view.y = oy - (oy - view.y) * (nz / view.z);view.z = nz;
  clampView();
}
const ZOOMS = [1, 1.5, 2, 3, 5], sizeOpen = ref(false);
function zoomStep(by) {
  smoothZoom.value = true;
  const r = area.value?.getBoundingClientRect();if (r) zoomAt(view.z * by, r.left + r.width / 2, r.top + r.height / 2);
}
const zoomIs = (z) => Math.abs(view.z - z) < 0.02;
function setZoom(z) {
  smoothZoom.value = true;
  const r = area.value?.getBoundingClientRect();if (r) zoomAt(z, r.left + r.width / 2, r.top + r.height / 2);
}
function followPointer(clientX, clientY) {
  if (view.z <= 1) return false;
  const r = area.value.getBoundingClientRect(), share = (at, size) => Math.min(1, Math.max(0, at / Math.max(1, size)));
  const x = (r.width - r.width * view.z) * share(clientX - r.left, r.width), y = (r.height - r.height * view.z) * share(clientY - r.top, r.height);
  if (x === view.x && y === view.y) return false;
  view.x = x;view.y = y;
  return true;
}
let pinchFrom = 1;
// Safari's on a computer only: on an iPhone a finger's gesture event, taken here, ended the
// pointer events the page's own pinch reads.
function pinchStart(e) { if (isTouch) return;e.preventDefault();pinchFrom = view.z; }
function pinchChange(e) { if (isTouch) return;e.preventDefault();zoomAt(pinchFrom * e.scale, e.clientX, e.clientY); }
function wheel(e) {
  if (!link) return;
  if (e.ctrlKey || e.metaKey) { zoomAt(view.z * Math.exp(-e.deltaY * (e.deltaMode === 1 ? 16 : 1) * 0.01), e.clientX, e.clientY);return; }
  const p = toPicture(canvas.value, e.clientX, e.clientY);if (!p.inside) return;
  const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
  link.send({ t: 'scroll', dx: e.deltaX * unit, dy: e.deltaY * unit, x: p.x, y: p.y });
}

// ---- keys ----
// Brings the keyboard up, also one iOS took away while the field kept the focus (a screenshot),
// when a tap on a text field found it gone and only the row left:
// focused already, a focus would do nothing. iOS brings it up only within the
// press and not for inputmode none, so both are settled here and now.
let askingKeyboard = false;
function askKeyboard() {
  const field = typing.value;if (!field) return;
  askingKeyboard = true;field.blur();askingKeyboard = false;
  field.setAttribute('inputmode', 'text');
  field.focus({ preventScroll: true });
}
function toggleKeyboard() {
  keyHint.value = false;autoOpened = false;
  if (!keyboardOpen.value && fieldOff.value) return;
  if (keyboardOpen.value) { keyboardOpen.value = false;if (isTouch) typing.value?.blur();return; }
  keyboardOpen.value = true;
  askKeyboard();
}
// The Mac's desktops (Spaces), with its own shortcut ⌃← ⌃→; the windows are listed again
// after the switch.
function space(code) {
  menuOpen.value = false;
  link?.send({ t: 'key', code, down: true, mods: ['ctrl'] });link?.send({ t: 'key', code, down: false, mods: ['ctrl'] });
  setTimeout(list, 900);
}
// Full screen, with the keys a browser keeps for itself (Ctrl+W, the Windows key) passed on
// where it can (Chrome, Edge); holding Esc leaves.
const canFullscreen = typeof document !== 'undefined' && document.fullscreenEnabled;
const fullscreen = ref(false);
async function toggleFullscreen() {
  if (document.fullscreenElement) return document.exitFullscreen();
  try { await document.documentElement.requestFullscreen();await navigator.keyboard?.lock?.(); } catch { /* refused */ }
}
const fullscreenChanged = () => { fullscreen.value = !!document.fullscreenElement;if (!fullscreen.value) navigator.keyboard?.unlock?.(); };
if (typeof document !== 'undefined') { document.addEventListener('fullscreenchange', fullscreenChanged);onBeforeUnmount(() => document.removeEventListener('fullscreenchange', fullscreenChanged)); }
function toggleMod(id) { if (held.has(id)) held.delete(id);else held.add(id);if (!isTouch) typing.value?.focus({ preventScroll: true }); }
function releaseMods() { held.clear(); }
function tap(code) {
  link?.send({ t: 'key', code, down: true, mods: mods() });link?.send({ t: 'key', code, down: false, mods: mods() });releaseMods();
  if (keyboardOpen.value) typing.value?.focus({ preventScroll: true });
}
function sendText(s) {
  if (!s) return;
  // With ⌘ ⌃ ⌥ held from the keys row, a typed character is a shortcut, not text.
  if (held.size && [...s].length === 1 && codeOfChar(s) && (held.has('meta') || held.has('ctrl') || held.has('alt'))) return tap(codeOfChar(s));
  // In pieces of at most 1000 characters, whole characters each: the server passes on
  // at most 4000 UTF-16 units at once.
  const chars = [...s];
  for (let i = 0; i < chars.length; i += 1000) link?.send({ t: 'text', s: chars.slice(i, i + 1000).join('') });
  releaseMods();
}
// From the typing field shown now: one left from before (another connection's, or replaced)
// types, presses and pastes nothing.
const fromField = (e) => !e?.currentTarget || e.currentTarget === typing.value;
function beforeInput(e) {
  if (!fromField(e)) { e.preventDefault?.();return; }
  if (e.isComposing || e.inputType === 'insertCompositionText') return;
  e.preventDefault();
  if (e.inputType === 'insertText' || e.inputType === 'insertReplacementText') sendText(e.data || e.dataTransfer?.getData('text') || '');
  else if (e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph') tap('Enter');
  else if (e.inputType === 'deleteContentBackward') tap('Backspace');
  else if (e.inputType === 'deleteContentForward') tap('Delete');
  else if (e.inputType === 'insertFromPaste' || e.inputType === 'insertFromDrop') {
    // A paste after ⌘V is that ⌘V's (gestureText); one without goes to the cursor.
    const s = e.data || e.dataTransfer?.getData('text') || '';
    if (e.inputType === 'insertFromPaste' && gestureText(s)) return;
    pasteAtCursor(s, true);
  }
}
// Text that came in some way beforeinput could not stop (on an iPhone, the keyboard's own
// suggestion to paste what Safari copied sent nothing).
// Several lines go by the Mac's paste, so a terminal does not run them one by one.
// composing: the field an input method is choosing characters in (null: none). Only that field's:
// one replaced meanwhile (another connection's, its composition never ended) holds up nothing.
let composing = null;
function typedAnyway(e) {
  if (!fromField(e)) return;
  const field = typing.value;if (!field || (composing && composing === field) || e?.isComposing || !field.value) return;
  const s = field.value;field.value = '';
  // A ⌘V's text come into the field (its paste and beforeinput let through): that ⌘V's, once.
  if (vPress && (e?.inputType === 'insertFromPaste' || vPress.state === 'waiting')) { gestureText(s);return; }
  if (/[\r\n]/.test(s)) pasteAtCursor(s, true);else sendText(s);
}
// The panel takes the phone keyboard's place; closing it brings the keyboard back.
function togglePanel() {
  compose.value = false;
  if (panel.value) { panel.value = false;if (!fieldOff.value) { keyboardOpen.value = true;typing.value?.focus({ preventScroll: true }); } return; }
  panel.value = true;typing.value?.blur();composeField.value?.blur();
  nextTick(() => goPage(pageNo.value, false));
}
function goPage(i, smooth = true) { pageNo.value = i;const el = pagesEl.value;if (el) el.scrollTo({ left: i * el.clientWidth, behavior: smooth ? 'smooth' : 'auto' }); }
function pageScroll() { const el = pagesEl.value;if (el && el.clientWidth) pageNo.value = Math.round(el.scrollLeft / el.clientWidth); }
function press(k) {
  if (k.text) return sendText(k.text);
  if (!k.mods) return tap(k.code);
  const m = [...new Set([...k.mods, ...held])];
  link?.send({ t: 'key', code: k.code, down: true, mods: m });link?.send({ t: 'key', code: k.code, down: false, mods: m });releaseMods();
}
function toggleCompose() {
  panel.value = false;
  // Closing the field goes back to the keyboard, not away from it.
  if (compose.value) { compose.value = false;if (!fieldOff.value) { keyboardOpen.value = true;typing.value?.focus({ preventScroll: true }); } return; }
  compose.value = true;
  nextTick(() => composeField.value?.focus({ preventScroll: true }));
}
// Send types the card's text where the Mac's cursor is and presses Return, as a message is
// sent; empty, it is Return alone. The pencil's field keeps the keyboard.
async function sendCompose() {
  // Kept in the field while still inside the tap: iOS brings its keyboard back only for a
  // focus inside the user's gesture, so the one after the sending (past an await) left the
  // keyboard down whenever the tap on the send button had taken the focus away.
  composeField.value?.focus({ preventScroll: true });
  // Nothing to take it: nothing of it is sent, and what is written stays in the card.
  if (!live.value) return;
  const s = composeText.value, l = link, job = pasteJob(l, false);
  if (!s) { tap('Enter');composeField.value?.focus({ preventScroll: true });return; }
  // Several lines go through the Mac's clipboard and ⌘V, as a paste: typed, each line break
  // would be a Return the app acts on. Not pasted, they stay here to send again.
  if (/[\r\n]/.test(s)) { if (!(await pasteAtCursor(s, true, l, job))) { if (link === l) composeField.value?.focus({ preventScroll: true });return; } }
  else { const chars = [...s];for (let i = 0; i < chars.length; i += 1000) l?.send({ t: 'text', s: chars.slice(i, i + 1000).join('') }); }
  // Sent as a message is: the text, then Return (a moment after a paste, so it lands first).
  // The connection ended, or another window chosen, meanwhile: no Return (it would act there).
  await new Promise((r) => setTimeout(r, 120));
  if (!jobLive(job)) return;
  l.send({ t: 'key', code: 'Enter', down: true, mods: [] });l.send({ t: 'key', code: 'Enter', down: false, mods: [] });
  if (composeText.value === s) { composeText.value = '';if (composeField.value) composeField.value.value = ''; }
  releaseMods();
  nextTick(growCompose);
  composeField.value?.focus({ preventScroll: true });
}
// The card grows with its text, up to five lines, then scrolls.
function growCompose() { const el = composeField.value;if (!el) return;el.style.height = 'auto';el.style.height = Math.min(el.scrollHeight, 5 * 22 + 12) + 'px'; }
// ---- apps ----
// The page opens on the Mac's open apps (RemoteHome.vue), and an app's window then fills
// it, made a phone's or tablet's shape on the Mac so its text reads as the device's own apps
// and a finger can hit its buttons; the whole screen is one choice among them. The Remote
// page keeps the whole screen as it was.
const appMode = ref('desktop'), apps = ref([]), icons = reactive({}), launching = ref(''), switcherOpen = ref(false), cardSwipe = reactive({});
const machineName = ref(''), recent = ref([]);
let iconsAsked = new Set(), launchTimer = 0, fitWait = null, fitSize = null, fitTimer = 0;
// Each choice of what to show (a window, the whole screen, the home, CastpaneOS's front
// window) makes those before it void, as does leaving the connection: a late answer or timer
// of an earlier one shows nothing, on this connection or the next.
let pick = 0;
// What the latest choice is for: { kind, id } of a window or screen, or null (the home, the
// desk with none in front). Kept apart from current, which is what is shown: a choice still
// being made its shape (or started) is what the menu's settings and a resize act on.
const chosenRef = shallowRef(null);
const chosenOf = (t) => (t ? { kind: t.kind, id: t.id, ...(t.bundle ? { bundle: t.bundle } : {}), ...(t.app ? { app: t.app } : {}), ...(t.title ? { title: t.title } : {}) } : null);
const newPick = (target = null) => { chosenRef.value = chosenOf(target);resumeItem = null;goneTarget = null;pickByHand = false;if (!(target?.kind === 'window' && target.id === trashWindow && (!target.bundle || target.bundle === FINDER))) trashWindow = null;return { n: ++pick, link }; };
// What the Mac said is gone (its start's answer): not gone back to by a connection made again.
let goneTarget = null;
// What a connection made again goes back to, and whether there was one the Mac said is gone (then
// nothing is taken in its place: picked by hand).
// A resume still under way is carried on as it is (the same target, the same time limit), and one
// given up on stays given up on (picked by hand): connecting again, by a hide or the direct link,
// never turns it into a first opening (the whole screen, the top window of the desk).
const backOf = () => {
  if (appMode.value === 'os' && deskBack.value) { const b = deskBack.value;return b.none ? { item: null, mode: 'os', dropped: b.lost || false, none: true, lostItem: b.lost && b.item ? { ...b.item } : null } : { item: { ...b.item }, mode: 'os', since: b.since }; }
  if (resumeItem) return { item: { ...resumeItem }, mode: appMode.value, since: resumeSince };
  if (pickByHand) return { item: null, mode: appMode.value, dropped: true };
  const item = resumeTarget();
  return { item, mode: appMode.value, dropped: !item && !!(chosenRef.value || current.value), none: appMode.value === 'os' && !item };
};
// What a connection was going back to, still waited for when it is refused before it opens: the
// one made in its place goes back to it only then. On the desk, the desk as that connection
// left it (its window still looked for, or its hint); off it, where that connection put the
// page (the home, or the whole screen) with the window or screen still to come. The home, the
// whole screen, the desk or a window chosen by hand meanwhile is the latest choice: nothing of
// before is gone back to over it (a window put back so would no longer be known as the
// Trash's, the choice having let go of that).
const backWaited = (back) => {
  if (!back) return false;
  if (appMode.value === 'os') return back.mode === 'os' && !!deskBack.value;
  if (appMode.value !== (back.mode === 'desktop' ? 'desktop' : 'home')) return false;
  return back.item ? !!resumeItem : back.dropped ? pickByHand : back.mode !== 'os';
};
// What a connection made again goes back to (the direct link gone, its setting changed, the page
// seen again): the latest choice, with its app (a window still being made its shape or started
// included), else what is shown; none once the Mac said it is gone.
function resumeTarget() {
  const c = chosenRef.value || (current.value && chosenOf(items.value.find((x) => sameTarget(x, current.value)) || current.value));
  return c && !sameTarget(c, goneTarget) ? { ...c } : null;
}
// The same window or screen, in a list: its kind and id, and its app where both say (an id the Mac
// gave since to another app's window is not it).
const sameItem = (x, t) => sameTarget(x, t) && (!t.bundle || !x.bundle || x.bundle === t.bundle);
// A window or screen gone back to that a list leaves out (a moment after connecting, a list may
// still miss it): waited for this long, the person told meanwhile, never another taken in its
// place; after that, chosen by hand.
const RESUME_WAIT = 60 * 1000;
let resumeSince = 0, pickByHand = false, resumeNone = false;
// How the desk's window was given up on, kept across connections with pickByHand: 'dock' (back,
// but in the Mac's Dock), 'unplaced' (back, but no longer placed on the desk), else true.
let lostHow = true;
const lostWhy = (v) => (v === 'dock' || v === 'unplaced' ? v : true);
// The window given up on so (its kind, id and app), kept with lostHow: the desk's hint offers
// that very window, by what it is, never another of its app's.
let lostItem = null;
// CastpaneOS's desk gone back to: the window that was in front ({ item, since }: that one only,
// its app the same, within RESUME_WAIT), or none ({ none }: nothing in front, or given up on:
// lost, with how). Null when the desk is opened by hand: its top window comes in front as usual.
const deskBack = ref(null);
const deskBackFor = computed(() => {
  const b = deskBack.value;
  if (!b) return null;
  return b.none ? { none: true } : { id: b.item.id, bundle: b.item.bundle || '', until: b.since + RESUME_WAIT };
});
// The desk did not get its window back (gone, another app's now, not in time; or back but in the
// Mac's Dock, or no longer placed on the desk, where it is not brought out or placed by itself):
// chosen by hand from now on.
function deskLost(how) {
  deskBack.value = { none: true, lost: lostWhy(how), item: deskBack.value?.item || null };
}
// Said on the desk itself, which has no picture's area to say it in while no window is in front:
// that the window gone back to is being looked for (another may be picked meanwhile), and, given
// up on, what to do next. Gone once a window is put in front by hand, or the desk is left. None
// when the desk was opened by hand, or left with no window in front on purpose.
const deskHint = computed(() => {
  const b = deskBack.value;
  if (appMode.value !== 'os' || !b) return '';
  if (!b.none) return ct('正在找原本的視窗…也可以直接點其他視窗。');
  // In the Mac's Dock, or not placed on the desk, and still in the Mac's list: said with a
  // button that brings that very window (deskHintWin). Its app may have other windows, and its
  // Dock icon brings whichever comes first, so that is not what is named. No longer listed: gone.
  if (b.lost === 'dock' && deskHintWin.value) return ct('原本的視窗縮到 Dock 裡了。點 Dock 裡它的縮圖可以拿出來，或直接點其他視窗。');
  if (b.lost === 'unplaced' && deskHintWin.value) return ct('原本的視窗不在桌面上了。可以按「放回桌面」，或直接點其他視窗。');
  return b.lost ? ct('原本的視窗已經不在了。請點其他視窗，或從 Dock 打開 App。') : '';
});
// The window the hint is about, as the Mac lists it now: that one by its id and its app, in the
// Mac's Dock or not placed on the desk. The hint's button puts it on the desk, in front (a
// choice by hand, as a click on a window is); none once the list no longer has it.
const deskHintWin = computed(() => {
  const b = deskBack.value;
  if (appMode.value !== 'os' || !b?.none || !b.item || (b.lost !== 'dock' && b.lost !== 'unplaced')) return null;
  return orderedWindows.value.find((w) => sameItem(w, b.item)) || null;
});
const deskHintGo = computed(() => (deskBack.value?.lost === 'dock' ? ct('拿出來') : ct('放回桌面')));
const stillPicked = (p) => !!p && p.n === pick && !!link && p.link === link;
// The window chosen last, if it is a window the Mac lists; else the one shown. The menu shows it
// and its settings change it, one and the same app.
// A window chosen that the Mac's list leaves out for a moment is still the one: as it was chosen.
// The Mac's list now giving its id to another app's window: not it (nothing then).
const menuWindow = computed(() => {
  const c = chosenRef.value;
  if (c?.kind !== 'window') return currentWindow.value;
  const x = items.value.find((y) => y.kind === 'window' && y.id === c.id);
  if (x) return sameItem(x, c) ? x : null;
  return c.bundle ? c : null;
});
const chosenWindow = () => menuWindow.value;
// Whether what is shown is the latest choice (or nothing is chosen): a window still opening is
// started with the settings as they are then, and the one before is not started again meanwhile.
const showingChosen = () => { const c = chosenRef.value, now = current.value;return !c || !now || (c.kind === now.kind && c.id === now.id); };
// Which ask a fit answer is for. fitOut: the asks sent on this connection whose answer has not
// come, oldest first (one given up on or cancelled stays: its answer still comes). A Mac that
// numbers them gives the ask's number back, and an answer is that ask's. One from before does
// not, and an answer may come by either way (the direct link or the server), so a later ask's
// could come first: one ask of a window is on its way at a time, the newest size waiting until
// the one before has answered (fitTo), and an answer is the window's one ask's. Never a time.
let fitOut = [], fitNo = 0;
// Windows whose fit answers cannot be told apart (numbered asks answered without their numbers
// while more than one was on its way): whether one more is still to come cannot be told. Their
// asks without a number are then not waited for: sent, and the window started after them, which
// the Mac does in that order (its fits and starts go one after another). Only the width noted for
// an app that cannot be made narrower is not learned for them.
const fitUnsure = new Set();
function fitsUnsure(id) {
  fitUnsure.add(id);fitOut = fitOut.filter((x) => x.id !== id);
  if (fitWait?.id !== id) return;
  // The newest size of that window, waiting for an answer that may not come: asked now.
  if (fitWait.waiting) fitWait.go();
  else fitWait.answer({ sent: true });
}
// The apps made the device's shape on this connection (fitTo).
const fitOnce = new Set();
const iconsKey = () => `castpane-icons-${machine}`, recentKey = () => `castpane-recent-${machine}`;
// The windows used last first, then those on the Mac's screen now.
// The windows used last first, then those on the screen, then the larger: an app's hidden
// window (Teams has one, 800 × 600, never drawn) comes after its real ones.
const orderedWindows = computed(() => {
  const rank = (w) => { const i = recent.value.indexOf(w.id);return i >= 0 ? i : 1000 + (w.here === false ? 1 : 0); };
  const area = (w) => (w.width || 0) * (w.height || 0);
  // Only apps in the Dock: a menu-bar helper's hidden window (a settings panel never shown)
  // was listed as if open. A Mac from before says nothing (dock undefined): all of them.
  // Nor a window the app keeps but does not show: on the desktop shown now, not on the
  // screen, not in the Dock (Notes's Account window): there is nothing to see, and closing it
  // did nothing, so it came back at the next list. On another desktop a window is off the
  // screen too, and stays.
  const unseen = (w) => w.here === false && !w.minimized && w.desk?.current === true;
  return items.value.filter((w) => w.kind === 'window' && w.dock !== false && !unseen(w)).sort((a, b) => rank(a) - rank(b) || area(b) - area(a));
});
const recentWindows = computed(() => orderedWindows.value.slice(0, 12));
const appTitle = computed(() => { const w = items.value.find((x) => current.value && x.kind === 'window' && x.id === current.value.id);return w ? w.app || w.title : ''; });
function startApps(m) {
  rereadAccount(); // the key row as another device may have set it
  machineName.value = m.name || '';machineId.value = m.id || '';
  closeWindowViews();macWindows.value = false;macRaise.value = false;quitWatch = null;dockAskedFor = new Set();inPlace = new Set();dockInPlace = false;
  // Nothing is open to type, press or paste by when a connection begins (the keys' row, the
  // panel of keys, the clipboard's buttons, the pencil's card and its draft), nor the bar's menu
  // or settings. One refused before it opened is tried again by itself and begins on the home:
  // what was opened on the whole screen meanwhile is not left there, where nothing is chosen for
  // it to go to. (The home is come to by this and by goHome only, which shuts them too.)
  keyboardOpen.value = false;panel.value = false;clipOpen.value = false;compose.value = false;composeText.value = '';menuOpen.value = false;settingsOpen.value = false;
  // Back after a while away: as it was (the whole screen, the home or an app's window).
  // CastpaneOS's desk too: back on it, its top window live again.
  const backToOs = resumeMode === 'os' && osAvailable.value;
  appMode.value = resumeMode !== 'desktop' ? 'home' : 'desktop';resumeMode = null;
  if (backToOs) {
    const b = resumeItem ? { item: resumeItem, since: resumeSince } : resumeNone || pickByHand ? { none: true, lost: pickByHand && lostHow, item: pickByHand ? lostItem : null } : null;
    resumeItem = null;
    // Given up on: said on the desk (deskHint), not in the picture's area, which is out of sight
    // with no window in front.
    // The Trash's window stays the Trash's (connect has kept it only for this desk): put in front
    // again, offered by the hint, or none in front as before. Going to the desk lets go of what
    // was chosen (as it does by hand), and with it of which window was opened as the Trash's;
    // left forgotten, another Finder window would be taken in its place when it closes.
    nextTick(() => { const bin = trashWindow;goOs();if (bin !== null) trashWindow = bin;deskBack.value = b;if (b?.lost) notice.value = ''; });
  }
  apps.value = [];launching.value = '';launchTitle = '';switcherOpen.value = false;iconsAsked = new Set();iconsAll = false;
  for (const k of Object.keys(icons)) delete icons[k];
  for (const k of Object.keys(snaps)) delete snaps[k];
  for (const k of Object.keys(bigThumbs)) delete bigThumbs[k];
  try { Object.assign(icons, JSON.parse(localGet(iconsKey()) || '{}')); } catch { /* none kept */ }
  try { recent.value = JSON.parse(localGet(recentKey()) || '[]').filter(Number.isInteger); } catch { recent.value = []; }
}
function used(id) { recent.value = [id, ...recent.value.filter((x) => x !== id)].slice(0, 20);localSet(recentKey(), JSON.stringify(recent.value)); }
// Icons the page has not kept, 40 at a time; kept on this device (the browser's own storage),
// so the home opens at once next time and only new apps are fetched.
// The open apps' first; every app's once all of them are shown.
let iconsAll = false;
function askIcons(all = false) {
  if (all) iconsAll = true;
  const missing = apps.value.filter((a) => (iconsAll || a.running) && !icons[a.bundle] && !iconsAsked.has(a.bundle)).slice(0, 40).map((a) => a.bundle);
  if (!missing.length) return;
  for (const b of missing) iconsAsked.add(b);
  link?.send({ t: 'icons', bundles: missing });
}
function appsMessage(msg) {
  if (msg.t === 'apps') { apps.value = msg.apps || [];noteApps(apps.value);askIcons(); }
  else if (msg.t === 'icons') {
    Object.assign(icons, msg.icons || {});
    try { localSet(iconsKey(), JSON.stringify(icons)); } catch { /* full: kept for now only */ }
    askIcons();
  } else if (msg.t === 'launched') {
    const here = !msg.newWindow && inPlace.delete(msg.bundle);
    if (!msg.ok && (here || launching.value === msg.bundle)) { if (launching.value === msg.bundle) cancelLaunch();toast(msg.newWindow ? ct('這個 App 沒有「新增視窗」') : ct('這個 App 打不開')); }
  } else if (msg.t === 'fitted') {
    const n = Number.isInteger(msg.n) && msg.n > 0 ? msg.n : 0;
    // Without a number, for a window whose answers could not be told apart (fitsUnsure): one more
    // of those may still come, so it says nothing of a numbered ask sent since (numbers dropped on
    // the way again, by a server from before). That ask is not waited for any more and nothing is
    // learned from it (its width included); until this connection ends.
    if (!n && fitUnsure.has(msg.id)) {
      macNumbered = false;
      if (fitWait?.id === msg.id && fitWait.n && !fitWait.waiting) { const w = fitWait;fitOut = fitOut.filter((x) => x !== w);w.answer({ sent: true }); }
      return;
    }
    const e = fitOut.find((x) => x.id === msg.id && (n ? x.n === n : !x.n || !numbersSeen));
    if (!e) return;
    if (n) numbersSeen = true;
    // A numbered ask answered without its number: numbers are dropped on the way; none again
    // until the Mac says so on that way.
    if (e.n && !n) {
      macNumbered = false;
      // More than one ask of this window on its way: which this answer is cannot be told (they
      // may come by two ways). None of them is taken for its width: the Mac makes them in order,
      // so the newest is what it ends at; its picture is started after it.
      if (fitOut.some((x) => x !== e && x.id === msg.id)) return fitsUnsure(msg.id);
    }
    fitOut.splice(fitOut.indexOf(e), 1);
    if (e === fitWait) fitWait.answer(msg);
    // The newest size of that window, waiting for this answer: asked now.
    if (fitWait?.waiting && fitWait.id === msg.id && !fitOut.some((x) => x.id === msg.id)) fitWait.go();
  }
  else if (msg.t === 'dock') {
    dockApps.value = msg.apps || [];for (const d of dockApps.value) if (d.running) dockAskedFor.delete(d.bundle);dockOthers.value = Array.isArray(msg.others) ? msg.others : [];dockTrash.value = msg.trash === true;dockTrashTitle.value = msg.trashTitle || '';
    askIconsFor(dockApps.value.map((a) => a.bundle));
  } else if (msg.t === 'dock-opened') {
    // The Mac asking first whether Castpane may reach that folder (Downloads, Documents…):
    // answered on the Mac, from the whole screen here or at it; opened then (late).
    // Named by the answer: another item may have been asked for since. A Mac from before
    // does not say which: the last one asked for.
    const asked = msg.trash ? ct('垃圾桶') : msg.name || dockAsked || fileOpening;
    if (msg.asking) {
      cancelLaunch();fileOpening = '';dockInPlace = false;
      // Already on the whole screen, the question is in the picture: nowhere else to send them.
      const there = appMode.value === 'desktop';
      opDialog({
        title: ct('Mac 上可能正在詢問權限'),
        text: (there ? ct('「{name}」還沒打開：macOS 可能正在問 Castpane 能不能打開它。看看畫面上或 Mac 上的詢問，按「允許」後就會打開。') : ct('「{name}」還沒打開：macOS 可能正在問 Castpane 能不能打開它。到整個螢幕或在 Mac 上看看，按「允許」後就會打開。')).replace('{name}', () => asked),
        buttons: there ? [{ text: ct('好'), bold: true }] : [{ text: ct('好') }, { text: ct('整個螢幕'), bold: true, onClick: goDesktop }],
      });
      return;
    }
    if (msg.late) { if (msg.ok) toast(ct('已在 Mac 上打開「{name}」').replace('{name}', () => asked));return; }
    const file = fileOpening, here = dockInPlace;fileOpening = '';dockInPlace = false;
    if (!msg.ok && (launching.value === FINDER || file || here)) { cancelLaunch();toast(ct('這個項目打不開，Dock 可能已經變了')); }
    else if (msg.ok && file) toast(ct('已在 Mac 上打開「{name}」').replace('{name}', () => file));
  }
  else if (msg.t === 'quit') { if (macWindows.value) setTimeout(() => link?.send({ t: 'dock' }), 1200);if (!msg.ok) { toast(ct('這個 App 沒有結束'));if (quitWatch?.bundle === msg.bundle) quitWatch = null; } }
}
// Icons for these bundles that the page has not kept yet (the Dock's, which `apps` may not
// have asked for).
function askIconsFor(bundles) {
  const missing = bundles.filter((b) => b && !icons[b] && !iconsAsked.has(b)).slice(0, 40);
  if (!missing.length) return;
  for (const b of missing) iconsAsked.add(b);
  link?.send({ t: 'icons', bundles: missing });
}
const launchingName = computed(() => launchLabel.value || apps.value.find((a) => a.bundle === launching.value)?.name || dockApps.value.find((a) => a.bundle === launching.value)?.name || items.value.find((w) => w.bundle === launching.value)?.app || launching.value);
// An app's windows to choose from, by its bundle id ('' when closed).
const windowsOf = ref('');
const windowsOfList = computed(() => orderedWindows.value.filter((w) => (w.bundle || w.app) === windowsOf.value));
const windowsOfName = computed(() => windowsOfList.value[0]?.app || apps.value.find((a) => a.bundle === windowsOf.value)?.name || '');
const appWindowCount = computed(() => { const b = currentWindow.value?.bundle;return b ? orderedWindows.value.filter((w) => w.bundle === b).length : 0; });
function showWindows(bundle) { if (bundle) windowsOf.value = bundle; }
// A Dock app's menu, with a right click (a computer): a new window, its windows, quit.
const dockMenu = ref(null);
function openDockMenu(a, e) {
  const has = items.value.some((w) => w.kind === 'window' && w.bundle === a.bundle && w.dock !== false);
  dockMenu.value = { a, has, x: Math.max(8, Math.min(e.clientX, innerWidth - 208)), y: Math.max(8, Math.min(e.clientY, innerHeight - 150)) };
}
// Its ⌘N on the Mac, then the window that was not there before shown (on CastpaneOS's desk, put there).
function newWindowOf(a) {
  const before = new Set(items.value.filter((w) => w.kind === 'window' && w.bundle === a.bundle).map((w) => w.id));
  link?.send({ t: 'launch', bundle: a.bundle, newWindow: true });
  waitForWindow(a.bundle, before, () => toast(ct('沒有開出新視窗')));
}
function allWindowsOf(a) {
  if (appMode.value === 'os') { for (const w of orderedWindows.value.filter((x) => x.bundle === a.bundle)) deskPlace(w); return; }
  showWindows(a.bundle);
}
// The Mac's Dock: asked for each time it opens; the windows in it from the list.
const dockOpen = ref(false), dockApps = ref([]);
// The Dock as shown: an app with a window listed is running, whatever the Dock said when last
// asked (an app just opened from here was not running yet then).
const dockShown = computed(() => {
  const open = new Set(items.value.filter((w) => w.kind === 'window' && w.bundle).map((w) => w.bundle));
  return dockApps.value.map((d) => (!d.running && open.has(d.bundle) ? { ...d, running: true } : d));
});
let dockAskedAt = 0, dockAskedFor = new Set();
// The folders and files kept at the Dock's right ({name, kind}, no path) and whether the Mac
// offers its Trash: a Mac from before sends neither, and is never asked to open them.
// trashTitle: its window's title there, in the Mac's language, which may not be the page's.
const dockOthers = ref([]), dockTrash = ref(false), dockTrashTitle = ref('');
// Whether the Mac knows minimize, quit and dock (its status says so): a Mac from before ends
// the session on a request it does not know, so they are not offered there.
const macWindows = ref(false);
// Whether it knows raise: a window brought out of its Dock without a picture of it.
const macRaise = ref(false);
// The Mac numbers its answers to clipboard and fit requests (status numbered); each connection
// learns it again from its own status.
let macNumbered = false, macWideShots = false;
// The Finder is never quit from here: nothing on this page starts it again.
const mayQuit = (w) => macWindows.value && !!w?.bundle && w.bundle.toLowerCase() !== 'com.apple.finder';
// The windows' sheet, the Dock and a card's menu belong to one Mac and one moment.
function closeWindowViews() { windowsOf.value = '';dockOpen.value = false;dockApps.value = [];dockOthers.value = [];dockTrash.value = false;dockTrashTitle.value = '';cardMenu.value = null; }
const dockWindows = computed(() => orderedWindows.value.filter((w) => w.minimized));
// From the key row's top to the stage's foot (its safe area too), kept clear under the Dock.
const dockFoot = ref(0);
function openDock() {
  const row = document.querySelector('.remote-keys-touch'), stage = row?.closest('.remote-stage');
  dockFoot.value = row && stage ? Math.max(0, Math.round(stage.getBoundingClientRect().bottom - row.getBoundingClientRect().top)) : 0;dockOpen.value = true;link?.send({ t: 'dock' });list(); }
// A folder or file from the Dock (by its place there) or the Trash, opened on the Mac; the
// Finder window that comes for it is shown: one that was not open before. A file opened in
// its own app brings none, and is given up on as an app without a window is.
const FINDER = 'com.apple.finder';
// A folder already open in the Finder is brought forward there, not opened again: its window
// (titled with the folder's name) is shown at once. A file opens in its own app: said, as
// there is no Finder window to wait for.
let fileOpening = '';
let dockAsked = '';
// On the whole screen, what the Dock opens comes up there, as from the Mac's own Dock: the
// picture stays the whole screen, and only a failure is said (the apps asked for, or true for a
// Dock item).
let inPlace = new Set(), dockInPlace = false;
// The one window of an app with that title: none when no window has it, or more than one does.
const titled = (bundle, title) => { const all = items.value.filter((x) => x.kind === 'window' && x.bundle === bundle && x.title === title);return all.length === 1 ? all[0] : null; };
// The Trash's window is told by its title and nothing else (the Mac's word for it, else the
// page's): open before, come while it is waited for, or looked for when the wait is over. Another
// Finder window, there before or come meanwhile (opened at the Mac, by another app), is never
// taken in its place, and neither is one of two with that title. Not told in time: chosen by hand
// (pickTrashWindow).
// Nor does another stand in for it afterwards. The window opened as the Trash's (trashWindow) is
// only ever itself, as long as it stays the one chosen (through a connection made again too):
// sending no picture, stopped or closed, it is not left for the Finder's next window, as another
// app's would be. And while it is still waited for, no window is taken by itself for another
// reason (the one shown closed, or one that sends no picture): trashOnly.
let trashWindow = null;
const trashOnly = (w) => !!launchTitle || (!!w && trashWindow !== null && w.id === trashWindow);
function showTrash(w) { trashWindow = w.id;if (appMode.value === 'os') deskRef.value?.place(w);else openWindow(w); }
// A window put on CastpaneOS's desk by the person's own hand from the page (an app picked from
// All apps, at once or once the Mac has started it; an app's windows asked for; a Dock folder
// open already), as one pressed on the desk (osChosen). Not said of the one in front and on
// show already: an app running already gives a window it had, which may be that very one
// (Finder asked for with the Trash's window in front), and nothing is chosen then.
// In front already: the window live here, or, when that is not it, the one the desk itself has
// in front and on show (the desk is asked: the page has no live window once a picture alone
// has stopped, or while a list left the window out, and the desk's window in front is the same;
// a choice said before and never come in front is over then, as when another is said).
function deskPlace(w) {
  if (osLive.value?.id !== w.id || w.minimized) { if (!w.minimized && deskRef.value?.inFront(w)) osByHand = false;else osChosen(w); }
  deskRef.value?.place(w);
}
function openFromDock(request, name, kind = 'folder', title = name) {
  dockAsked = name;
  const finder = items.value.filter((x) => x.kind === 'window' && x.bundle === FINDER);
  link?.send({ t: 'dock-open', ...request });
  if (appMode.value === 'desktop') { dockInPlace = true;return; }
  const byTitle = request.trash === true;
  const open = kind === 'folder' && (byTitle ? titled(FINDER, title) : finder.find((x) => x.title === title));
  if (open) { if (byTitle) showTrash(open);else if (appMode.value === 'os') deskPlace(open);else openWindow(open);return; }
  // A file: said once the Mac says it opened (dock-opened below).
  if (kind === 'file') { fileOpening = name;return; }
  waitForWindow(FINDER, new Set(finder.map((x) => x.id)), () => {
    const now = byTitle ? titled(FINDER, title) : items.value.find((x) => x.kind === 'window' && x.bundle === FINDER && x.title === title);
    if (now && byTitle) return showTrash(now);
    if (now) { if (appMode.value === 'os') { osByHand = true;deskRef.value?.place(now); } else openWindow(now);return; }
    if (byTitle) pickTrashWindow();else noWindow();
  }, name, 15, byTitle ? title : '');
}
// The Trash asked for, and no one window told to be its own (its title in a language the page was
// not told, or two windows with it): the Finder's windows to choose from, by hand. On
// CastpaneOS's desk they are put there, as "Show all windows" does. No Finder window at all: as an
// app that opened none.
function pickTrashWindow() {
  if (!orderedWindows.value.some((x) => x.bundle === FINDER)) return noWindow();
  const on = machine;
  opDialog({ title: ct('認不出哪個視窗是垃圾桶'), text: ct('垃圾桶應該已經在 Mac 上打開，但從視窗標題認不出是哪一個。請從 Finder 的視窗裡選。'),
    buttons: [{ text: ct('取消') }, { text: ct('顯示 Finder 的視窗'), bold: true, onClick: () => { if (machine === on && link) allWindowsOf({ bundle: FINDER }); } }] });
}
function openDockOther(index, o) { const item = o || dockOthers.value[index];if (item?.name) openFromDock({ index, name: item.name }, item.name, item.kind === 'file' ? 'file' : 'folder'); }
function openDockTrash() { openFromDock({ trash: true }, ct('垃圾桶'), 'folder', dockTrashTitle.value || ct('垃圾桶')); }
// A window gone from here (closed, or put in the Dock): the one shown now goes back home.
// waitOn: the wait under way (the Trash's window, say) is not ended by that; it goes on from
// there. bare: the desk, when that is where it goes back to, brings no window in front by
// itself (the closed one may still be in its list, and no other was chosen); the window waited
// for is put in front when it comes.
function leaveIfShown(w, waitOn = false, bare = waitOn) {
  if (current.value?.kind !== 'window' || current.value.id !== w.id) return;
  // On CastpaneOS's desk only that window's picture stops: the desk stays.
  if (appMode.value === 'os') { choose(null);link?.send({ t: 'stop', keep: true });current.value = null;hasPicture.value = false;osLive.value = null;return; }
  goBack(waitOn);
  if (bare && appMode.value === 'os') deskBack.value = { none: true };
}
// A window in the Dock, tapped on the whole screen: it comes out there, as from the Mac's own
// Dock, and the picture stays the whole screen. Elsewhere (or a Mac from before) it is shown.
function openDockWindow(w) {
  if (appMode.value !== 'desktop' || !macRaise.value) { openWindow(w);return; }
  link?.send({ t: 'raise', id: w.id });
  w.minimized = false;
}
function minimizeWindow(w) {
  link?.send({ t: 'minimize', id: w.id });
  w.minimized = true;
  leaveIfShown(w);
}
function closeWindow(w) {
  link?.send({ t: 'close', id: w.id });
  recent.value = recent.value.filter((x) => x !== w.id);items.value = items.value.filter((x) => !(x.kind === 'window' && x.id === w.id));switcherCards.value = switcherCards.value.filter((x) => x.id !== w.id);
  leaveIfShown(w);
}
// ⌘Q on the Mac, asked first: every window of the app goes (one with unsaved documents asks
// on the Mac).
function quitApp(w) {
  const name = w.app || apps.value.find((a) => a.bundle === w.bundle)?.name || w.bundle;
  opDialog({
    title: ct('結束「{name}」？').replace('{name}', () => name),
    text: ct('像在 Mac 上按 ⌘Q，這個 App 的所有視窗都會關閉。有沒存的文件時，Mac 上會先問要不要存。'),
    buttons: [{ text: ct('取消') }, { text: ct('結束'), bold: true, color: 'red', onClick: () => {
      link?.send({ t: 'quit', bundle: w.bundle });
      quitWatch = { bundle: w.bundle, name, at: Date.now() };setTimeout(list, 3000);
      const gone = new Set(items.value.filter((x) => x.kind === 'window' && x.bundle === w.bundle).map((x) => x.id));
      items.value = items.value.filter((x) => !gone.has(x.id));switcherCards.value = switcherCards.value.filter((x) => !gone.has(x.id));
      if (current.value?.kind === 'window' && gone.has(current.value.id)) leaveIfShown(current.value);
    } }],
  });
}
// The list came: a window of the app being opened, or the one to come back to.
// An app asked to quit that still has its windows a few seconds on: it asks something on the Mac
// (unsaved documents, or its own "Quit?"), which the page cannot see from here.
let quitWatch = null;
function quitStillOpen() {
  if (!quitWatch || Date.now() - quitWatch.at < 2500) return;
  const w = quitWatch;quitWatch = null;
  if (Date.now() - w.at > 15000 || !items.value.some((x) => x.kind === 'window' && x.bundle === w.bundle)) return;
  const there = appMode.value === 'desktop';
  opDialog({ title: ct('「{name}」還沒結束').replace('{name}', () => w.name), text: there ? ct('它可能正在 Mac 上詢問（例如要不要存檔），可以在畫面上回答。') : ct('它可能正在 Mac 上詢問（例如要不要存檔），可以到整個螢幕回答。'),
    buttons: there ? [{ text: ct('好'), bold: true }] : [{ text: ct('好') }, { text: ct('整個螢幕'), bold: true, onClick: () => goDesktop() }] });
}
// As the Mac's Force Quit: no question asked, nothing saved. Asked once more here.
function forceQuit(w) {
  w = { ...w, name: w.name || w.app || apps.value.find((a) => a.bundle === w.bundle)?.name || w.bundle };
  const on = machine;
  opDialog({ title: ct('強制結束「{name}」？').replace('{name}', () => w.name), text: ct('這是強制結束：App 會直接關掉，不會先存檔或詢問，沒存的內容和它正在做的事都可能不見。'),
    buttons: [{ text: ct('取消') }, { text: ct('強制結束'), bold: true, color: 'red', onClick: () => {
      // Only to the Mac it was asked about: the page may have gone to another since.
      if (machine !== on || !link) return;
      // Its window, if it is the one shown, goes with it: home, rather than "the picture
      // stopped" over a window no longer there.
      if (currentWindow.value?.bundle === w.bundle) leaveIfShown(currentWindow.value);
      link.send({ t: 'quit', bundle: w.bundle, force: true });
      const gone = new Set(items.value.filter((x) => x.kind === 'window' && x.bundle === w.bundle).map((x) => x.id));
      items.value = items.value.filter((x) => !gone.has(x.id));
      setTimeout(list, 1500);
    } }] });
}
function appsListed() {
  quitStillOpen();
  if (launching.value) {
    // Waited for by its title (the Trash): that window only, whatever else the app opened since.
    const w = launchTitle ? titled(launching.value, launchTitle) : items.value.find((x) => x.kind === 'window' && x.bundle === launching.value && !skipped(x.id));
    if (w) { const trash = !!launchTitle;launching.value = '';launchTitle = '';launchGone = null;clearInterval(launchTimer);if (trash) showTrash(w);else if (appMode.value === 'os') deskPlace(w);else openWindow(w); }
  } else if (resumeItem && appMode.value === 'home') {
    // Not in this list (left out for a moment): the next that has it opens it, unless something
    // else is chosen meanwhile (newPick).
    // Its id given to another app's window since, or not back in time: not opened.
    const w = items.value.find((x) => sameTarget(x, resumeItem));
    const late = Date.now() - resumeSince > RESUME_WAIT;
    if (w || late) {
      const r = resumeItem;resumeItem = null;
      if (!late && w?.kind === 'window' && sameItem(w, r)) openWindow(w);
      else { pickByHand = true;notice.value = ct('原本的視窗已經不在了，請從清單另選一個。'); }
    }
  }
}
// The Mac's own app launchers (Apps, Launchpad) open a full-screen panel, not a window that can
// be shown alone: here they open All apps, which is the same list.
const LAUNCHERS = new Set(['com.apple.apps.launcher', 'com.apple.launchpad.launcher']);
const allAppsAsked = ref(0);
// Apps macOS keeps out of a window's own picture (System Settings: its windows are not
// captured alone): started, then offered the whole screen at once rather than waited for.
const WHOLE_SCREEN_ONLY = new Set(['com.apple.systempreferences']);
function openApp(a) {
  // The whole screen stays: the app is brought forward (or started) on it, as the Mac's Dock does.
  if (appMode.value === 'desktop') { inPlace.add(a.bundle);link?.send({ t: 'launch', bundle: a.bundle });return; }
  if (LAUNCHERS.has(a.bundle)) { if (appMode.value === 'os') { osAllOpen.value = true;askIcons(true);return; } if (appMode.value !== 'home') goHome();allAppsAsked.value++;return; }
  if (WHOLE_SCREEN_ONLY.has(a.bundle)) {
    link?.send({ t: 'launch', bundle: a.bundle });
    opDialog({ title: ct('「{name}」只能在整個螢幕操作').replace('{name}', () => a.name), text: ct('macOS 不讓它的視窗單獨顯示。它已在 Mac 上打開，可以到整個螢幕使用。'), buttons: [{ text: ct('取消') }, { text: ct('整個螢幕'), bold: true, onClick: goDesktop }] });
    return;
  }
  const w = recentWindows.value.find((x) => x.bundle === a.bundle);
  // On CastpaneOS's desk the app's window comes up there, not alone.
  if (w) return appMode.value === 'os' ? deskPlace(w) : openWindow(w);
  // Not open, or open with no window: started (or asked for a window), then shown once it has one.
  link?.send({ t: 'launch', bundle: a.bundle });
  waitForWindow(a.bundle);
}
// Opening an app given up on from the page: its window, if one comes, is not shown.
function stopLaunch() { launching.value = '';launchSkip = null;launchTitle = '';launchGone = null;launchLabel.value = '';clearInterval(launchTimer); }
// The wait ended on its notice, or by the Mac saying it did not open: the closed window it was
// begun after (launchGone) is left as well, as when the wait gives up.
function cancelLaunch() { const gone = launchGone;stopLaunch();if (gone) leaveIfShown(gone, false, true); }
// A window of the app, other than one just gone (an id) or those open before (a Set of ids),
// looked for each second for 15 seconds.
let launchSkip = null;
// The title the window waited for must have (the Trash's), '' for any window of the app. It ends
// with the wait (found, given up, cancelled, another window opened alone, the connection ended):
// a list come after that finds nothing by it. So does another choice made by hand end it: the
// whole screen gone to (goDesktop), another window put in front on CastpaneOS's desk (osChosen).
// The Trash's window, come after that, takes nothing over; it is one more of the Finder's windows
// to open. A window the desk puts in front by itself (one kept from before, back in the list) is
// no choice, and the wait goes on: the Trash's window still comes, in front of it.
let launchTitle = '';
// The window shown that closed, while its app's next one is looked for in its place: left for
// the home however that wait ends with no window (given up, cancelled on its notice, refused by
// the Mac, another wait begun in its place).
let launchGone = null;
// The choice (pick) the wait was begun under.
let launchPick = 0;
// What the person asks for now: a wait they began (an app, a Dock folder, the Trash, a new
// window; not the page's own look for a window's next one, which skips that window's id) since
// the window shown was chosen. A window chosen by hand after the wait began is not held to it.
// The Trash's is ended by any choice by hand, so while it goes on it is what is asked for.
// The window chosen, asked for again at another size (the setting to fit windows switched, its
// app put on or off the list of those left at their own size): a new pick, so what was on its
// way for the size before shows nothing, but the same choice. A wait the person began under it
// is still what they ask for, not one from before another window was chosen.
function samePick(w) { const kept = launchPick === pick, p = newPick(w);if (kept) launchPick = pick;return p; }
const askedNow = () => !!launching.value && typeof launchSkip !== 'number' && (launchPick === pick || !!launchTitle);
const skipped = (id) => (launchSkip instanceof Set ? launchSkip.has(id) : id === launchSkip);
// The name shown while waiting, when it is not the app's (a folder the Finder opens).
const launchLabel = ref('');
// None by then: giveUp, or a toast.
// An app with no window of its own to show (one in the menu bar, one that only draws over
// the whole screen) is offered the whole screen instead.
function noWindow() {
  opDialog({ title: ct('這個 App 沒有開出視窗'), text: ct('有些 App 只在選單列或整個螢幕上出現，沒有可以單獨顯示的視窗。要改看整個螢幕嗎？'), buttons: [{ text: ct('取消') }, { text: ct('整個螢幕'), bold: true, onClick: goDesktop }] });
}
function waitForWindow(bundle, skip = null, giveUp = noWindow, label = '', most = 15, title = '') {
  // Begun in the place of the wait after a window that closed: that window is left first.
  const gone = launchGone;launchGone = null;
  if (gone && gone.id !== skip) leaveIfShown(gone, false, true);
  launching.value = bundle;launchSkip = skip;launchLabel.value = label;launchTitle = title;launchPick = pick;
  clearInterval(launchTimer);
  let tries = 0;
  launchTimer = setInterval(() => { if (!launching.value || ++tries > most) { clearInterval(launchTimer);if (launching.value) { launching.value = '';launchSkip = null;launchTitle = '';launchGone = null;launchLabel.value = '';giveUp(); } return; } list(); }, 1000);
  if (skip) list();
}
// Waiting for the window after one gone is dropped once the person goes elsewhere.
function stopFollowing() { if (launchSkip) stopLaunch(); }
onBeforeUnmount(() => { clearInterval(launchTimer);clearTimeout(fitTimer); });
// The window made the shape of the area it fills here, in points as this page's pixels:
// its text then comes out the size of this device's own. An app that cannot be that
// narrow keeps the width it can have, and the picture fits as before.
// The Mac brings the window to the front first, out of full screen and onto the desktop
// shown (one left there stayed at Connecting), and puts it back when another app opens.
// Whether this window is made the device's shape at all: not with the setting off, an app
// left at its own size, or a computer's window alone (only CastpaneOS's windows are).
const needsFit = (w) => prefs.fit !== false && (isTouch || appMode.value === 'os') && !neverFits(w.bundle);
// Resolves to { how, m }: 'skip' (not made its shape: shown as it is), 'nosize' (no area to
// measure yet), 'fitted' or 'failed' (the Mac's answer m), 'sent' (not waited for: fitUnsure),
// 'timeout' (none in 15 s) or
// 'cancelled' (another choice since, or the connection left: nothing to show).
function fitTo(w, p = { n: pick, link }) {
  if (!needsFit(w)) return Promise.resolve({ how: 'skip' });
  const r = area.value?.getBoundingClientRect();
  // A phone or tablet's whole area, or a CastpaneOS window's body on a computer.
  if (!r || !r.width) return Promise.resolve({ how: 'nosize' });
  const size = { width: Math.max(240, Math.round(r.width)), height: Math.max(240, Math.round(r.height)) };
  // One ask waits at a time: a new one ends the one before (its answer, if it comes, is dropped).
  const ask = (want) => {
    fitWait?.cancel();
    if (!stillPicked(p)) return Promise.resolve('cancelled');
    return new Promise((resolve) => {
      // Its number when the Mac gives them back; otherwise one more answer owed for this window.
      const n = macNumbered ? (fitNo = fitNo % 2147483647 + 1) : 0;
      const entry = { id: w.id, n };
      const done = (m) => { clearTimeout(t);if (fitWait === entry) fitWait = null;resolve(m); };
      entry.go = () => {
        entry.waiting = false;
        const unsure = !n && fitUnsure.has(w.id);
        if (!unsure) fitOut.push(entry);
        // On CastpaneOS's desk each window keeps the shape of its own box: the one before is
        // left so (keep), not put back at each switch and made again when it comes back.
        p.link.send({ t: 'fit', id: w.id, ...want, ...(n ? { n } : {}), ...(appMode.value === 'os' ? { keep: true } : {}) });
        if (unsure) entry.answer({ sent: true });
      };
      // Switching desktops and leaving full screen take the Mac a few seconds each (up to
      // about 12.5 in all, Session.fit). Given up on (or cancelled), its answer may still come,
      // and is known for this ask's when it does (appsMessage).
      const t = setTimeout(() => done(null), 15000);
      entry.answer = (m) => done(m);
      entry.cancel = () => done('cancelled');
      fitWait = entry;
      // Without numbers, an ask of this window still on its way: this one waits for its answer.
      if (!n && fitOut.some((x) => x.id === w.id)) entry.waiting = true;
      else entry.go();
    });
  };
  // An app wider than it can be made (a browser's least width): made taller too, to the
  // device's shape, so the picture fills it top to bottom rather than leaving bands; as tall as
  // the Mac's screen allows. Each ask takes the Mac a second or more: an app already made so on
  // this connection is asked at its width at once. Its first each connection asks the area's
  // size, and the answer puts the width noted right (narrower, or none once it fits).
  const taller = (width) => ({ width, height: Math.min(8000, Math.round(width * size.height / size.width)) });
  const known = w.bundle && fitOnce.has(w.bundle) ? noFit.narrow[w.bundle]?.width : 0;
  const first = known > size.width + 8 ? taller(known) : size;
  const result = (m) => (m === 'cancelled' || !stillPicked(p) ? { how: 'cancelled' } : !m ? { how: 'timeout' } : m.sent ? { how: 'sent' } : { how: m.ok ? 'fitted' : 'failed', m });
  return ask(first).then(async (m) => {
    if (m === 'cancelled' || !stillPicked(p)) return { how: 'cancelled' };
    if (m?.ok && w.bundle) {
      fitOnce.add(w.bundle);
      if (first === size && m.width <= size.width + 8) forgetNarrow(w.bundle);
    }
    if (m?.ok && m.width > first.width + 8) {
      noteNarrow(w.bundle, w.app || w.title, m.width);
      const again = await ask(taller(m.width));
      if (again === 'cancelled' || !stillPicked(p)) return { how: 'cancelled' };
      if (again?.ok) m = again;
    }
    fitSize = m?.ok || m?.sent ? size : null;
    return result(m);
  });
}
// A window that sends no picture (hidden, never drawn): the app's next window instead, once.
// Timed from its start answered (armPictureWatch), not from its choice: a start still waiting for
// its turn, or for its answer, is not given up on for another window.
// Not for the Trash's window, nor when the 5 s end while the Trash's is waited for (trashOnly):
// no other is taken then, and none later on behind what is said of the Trash.
let noPicture = 0, pictureWatch = null;
onBeforeUnmount(() => clearTimeout(noPicture));
function watchPicture(w, tried, p) { clearTimeout(noPicture);pictureWatch = { w, tried, p }; }
function armPictureWatch(msg) {
  const pw = pictureWatch;
  if (!pw || msg.kind !== 'window' || msg.id !== pw.w.id) return;
  pictureWatch = null;clearTimeout(noPicture);
  const { w, tried, p } = pw;
  noPicture = setTimeout(() => {
    if (!stillPicked(p) || hasPicture.value || appMode.value !== 'app' || !current.value || current.value.id !== w.id || trashOnly(w)) return;
    const next = orderedWindows.value.find((x) => x.bundle && x.bundle === w.bundle && x.id !== w.id && !tried.has(x.id));
    if (!next) return;
    recent.value = recent.value.filter((x) => x !== w.id);
    openWindow(next, false, new Set([...tried, w.id]));
  }, 5000);
}
// The picture of each app as it was left, at the card's sharpness: the Mac's thumbnails are
// 320 wide, blurred on a phone's card. Small on purpose, as Safari closes a page whose
// pictures and canvases take too much: 600 wide (a card is about 240 points), JPEG, the last
// 8, for this session only, and the canvas used to make one emptied at once (Safari frees a
// canvas's memory late, and a page past its limit is closed). CastpaneOS keeps them up to
// 1800 wide on a computer, as its windows are that large and its browser has room for 8 of
// them; 1200 by touch, a phone's window being no wider than that in its pixels.
const snaps = reactive({});
function snapCurrent() {
  try {
    const c = canvas.value, w = currentWindow.value;
    if (!c || !w || !hasPicture.value || (appMode.value !== 'app' && appMode.value !== 'os') || !c.width) return;
    // On CastpaneOS's desk the window stays on show, as sharp as its live picture was.
    const s = document.createElement('canvas');s.width = Math.min(c.width, appMode.value === 'os' ? (isTouch ? 1200 : 2400) : 600);s.height = Math.round(s.width * c.height / c.width);
    s.getContext('2d').drawImage(c, 0, 0, s.width, s.height);
    delete snaps[w.id];snaps[w.id] = s.toDataURL('image/jpeg', 0.8);s.width = s.height = 0;
    for (const k of Object.keys(snaps).slice(0, -8)) delete snaps[k];
  } catch { /* no picture to keep */ }
}
async function openWindow(w, keepOrder = false, tried = new Set(), again = false) {
  // The last window picked is the one shown: one picked before it, still being made its
  // shape, shows nothing when its answer comes.
  // again: the window chosen, asked for at another size (samePick). What the person waits for
  // goes on; only the page's own look for a window's next one ends, as with any window opened.
  const p = again ? samePick(w) : newPick(w);
  if (!again || typeof launchSkip === 'number') stopFollowing();
  snapCurrent();
  switcherOpen.value = false;menuOpen.value = false;settingsOpen.value = false;
  if (!keepOrder) used(w.id);
  // The window already shown, picked again (from the switcher, say): left as it is, rather than
  // made its shape and started again, which took a few seconds for the same picture.
  if (!keepOrder && appMode.value === 'app' && hasPicture.value && current.value?.kind === 'window' && current.value.id === w.id && !notice.value && !areaMoved()) return;
  if (appMode.value !== 'app') { fromOs = appMode.value === 'os' || (appMode.value === 'desktop' && fromOs);appMode.value = 'app';mode.value = 'direct'; }
  // While it is made its shape, nothing of the picture before is drawn or shows.
  choose(w);
  // Nothing is typed at the picture shown meanwhile either (this window's before it is made its
  // shape, or another's): not until the start that follows is answered.
  started.value = null;
  resetView();hasPicture.value = false;notice.value = ct('正在打開…');
  await nextTick();
  if (!stillPicked(p)) return;
  let fit = await fitTo(w, p);
  if (fit.how === 'cancelled' || !stillPicked(p)) return;
  // The area changed size while it was made its shape (the keyboard, the window turned): made
  // the size it has now before it is shown (refitSoon leaves a window still opening to this),
  // again while it keeps changing, three times at most.
  for (let again = 0; again < 3 && (fit.how === 'fitted' || fit.how === 'sent') && areaMoved(); again++) {
    fit = await fitTo(w, p);
    if (fit.how === 'cancelled' || !stillPicked(p)) return;
  }
  show(w);
  // Still changing after those: made the size it settles at, once it has (refitSoon).
  if (areaMoved()) refitSoon();
  watchPicture(w, tried, p);
}
// CastpaneOS: by touch on a tablet (not a phone, too small for a desk of windows); with a
// mouse, 1024 wide or more. Its windows' pictures
// read again every five seconds while it is up and shown (a list takes the Mac about half a
// second of work).
const osAvailable = computed(() => typeof window !== 'undefined' && (isTouch ? deviceKind() !== 'phone' : window.innerWidth >= 1024));
const deskRef = ref(null), machineId = ref(''), osLive = ref(null), osAllOpen = ref(false);
// The window shown that the Mac said is closed (stopped, closed) or gone (its own start's error):
// its last picture may stay a while (its app's next window looked for, or the page left where it
// is), but it takes nothing. Until it is started all the same and shown; another picture shown
// in its place is not held to it. The connection's own (endOps).
const dead = shallowRef(null);
// The window or screen whose start the Mac answered last (started, taken and shown): its
// picture is the one the Mac gives what is typed and pointed. None once that picture stopped
// while another was being started or made its shape, until that one's start is answered.
const started = shallowRef(null);
// Whether the picture shown can be typed, pressed and pointed at: its start answered (not one
// only asked for, whose window may be gone by the time the Mac comes to it, nor one the Mac
// has turned from, nor while it or another is being made its shape, which the Mac puts in
// front), and not one closed or gone. On the desk with no window in front there is none (the
// pencil's card or the key panel may still be open there by touch). Nor is there one while a
// window chosen is not shown yet (made its shape before its first start: its keyboard may be
// up, and the Mac has not said it is there at all). Nor on the whole screen with no screen
// started (the list not come yet, the screen not in it, none allowed): its keys, card and
// clipboard are there, and the Mac would give what they send to whatever it has in front.
// Only the home, with nothing chosen and none shown, is not held to this: it has no key, card
// or clipboard to press (goHome closes them), and its typing field is disabled (fieldOff).
const live = computed(() => !(appMode.value === 'os' && !osLive.value) && (current.value ? sameTarget(current.value, started.value) && !sameTarget(current.value, dead.value) : !chosenRef.value && appMode.value === 'home'));
// Said closed or gone: what was typed at it and still waits for the direct link is not sent
// (nor at any stop the Mac says: onMessage).
watch(dead, (d) => { if (d) link?.dropHeld?.(); }, { flush: 'sync' });
// Whether the typing field can be had at all: not with nothing chosen (the home, the desk with
// no window in front), nor when what is chosen is closed or gone. A window being opened keeps
// it (a keyboard up stays up from one window to the next); what is typed meanwhile goes nowhere.
const fieldOff = computed(() => !chosenRef.value || sameTarget(chosenRef.value, dead.value) || (appMode.value === 'os' && !osLive.value));
// A start's error that says the window is gone, said of the one shown (its own start's, or the
// Mac's own start again of it): nothing is typed at it from now on.
function goneShown(msg) { if (msg.where === 'start' && msg.message === 'gone' && sameTarget(wanted, current.value)) dead.value = { ...current.value }; }
// Off: the typing field is let go with what it held, and cannot be gone back to (it is
// disabled: Tab passes it by, a focus asked for is not given) until something is chosen again.
// On a computer the field it had while the page stayed where it was (its app's next window
// followed to, the same window started after all) is given back then, unless something else
// has the focus by now (the pencil's card, written in meanwhile); not after the home, and not
// by touch (a keyboard comes up only by the person's own tap), nor on a connection made after
// this one ended.
let fieldHeld = false;
const focusNowhere = () => !document.activeElement || document.activeElement === document.body;
watch(fieldOff, (off) => {
  const field = typing.value;
  if (!off) { if (fieldHeld) { fieldHeld = false;nextTick(() => { if (focusNowhere()) typing.value?.focus({ preventScroll: true }); }); } return; }
  fieldHeld = !isTouch && linkOpen && appMode.value !== 'home' && !!field && document.activeElement === field;
  if (isTouch) keyboardOpen.value = false;
  field?.blur();fieldLeft();
});
// The Mac's list has come for this connection (its home stops saying it is loading).
const listed = ref(false);
// A window put in front on the desk by the person's own hand (the desk says so: pressed, taken
// from its Dock or its hint; not one the desk brings back by itself): that choice stays. The
// Trash's window still waited for is no longer brought in front of it.
// (osByHand: the window that comes in front next was put there by hand. Only that ends what the
// Trash's window is; another the desk brings in front by itself, back on it or as a list comes,
// does not, so the Trash's window taken out again later is still the Trash's. It names the
// window pressed and counts for that window only: a press does not always change the desk's
// window in front (one still marked in front there that the Mac had put in its Dock), and is
// then not taken, later, for a choice of another window. The window of a Dock folder that was
// not open, placed once it has opened, is by hand as well: whichever comes next.)
let osByHand = false;
function osChosen(win) { osByHand = win ? win.id : true;if (launchTitle) stopLaunch(); }
// The desk's window in front, live over its body: its picture started when it changes, the
// box only moved when the window is dragged or resized. None in front: the picture stops.
function osFocus(f) {
  if (appMode.value !== 'os') return;
  osDesk.value = f?.desk || null;
  // (None in front is no choice of another window, and comes of the desk itself too: resized,
  // a list without the window for a moment, its hint up after a connection made again. The
  // Trash's window stays the Trash's until something else is chosen; left forgotten, it would
  // come back as any Finder window, and another be taken in its place when it closes.)
  if (!f) { const bin = trashWindow;osByHand = false;osPick = newPick(null);if (bin !== null) trashWindow = bin;choose(null);if (osLive.value) { snapCurrent();link?.send({ t: 'stop', keep: true });current.value = null;hasPicture.value = false; } osLive.value = null;return; }
  const changed = osLive.value?.id !== f.win.id;
  if (deskBack.value) { deskBack.value = null;if (pickByHand) { pickByHand = false;notice.value = ''; } }
  osLive.value = { id: f.win.id, rect: f.rect };
  // A window in front that is not made the desk's shape (the setting off, or its app left at its
  // own size): its picture starts as it is, and a drag or resize only moves the box.
  if (!changed && !needsFit(f.win)) { clearTimeout(osFitTimer);return; }
  if (changed) { if (osByHand !== true && osByHand !== f.win.id) osByHand = false;const bin = !osByHand && f.win.id !== trashWindow ? trashWindow : null;osByHand = false;osPick = newPick(f.win);if (bin !== null) trashWindow = bin; }
  const p = osPick;
  // The Mac's window made the shape of this one's body (no bands around its picture), then its
  // picture started; made again once a resize has settled. Measured against the size it was
  // last made, not the step before: a drag's last small steps once cancelled the refit, and the
  // picture was left stretched over the larger window.
  const refit = async () => {
    if (!stillPicked(p) || osLive.value?.id !== f.win.id) return;
    // Not while typing: the area is then the desk's size, not the window's. Made once the
    // keyboard has gone (the desk grows back and says so; nothing is taken as fitted); a window
    // come to the front meanwhile is shown as it is.
    if (osTyping.value) { osFitted = null;if (!hasPicture.value) show(f.win);return; }
    const size = { width: f.rect.width, height: f.rect.height };
    const fit = await fitTo(f.win, p);
    // Another window in front, the desk left or the connection ended meanwhile: not shown.
    if (fit.how === 'cancelled' || !stillPicked(p) || osLive.value?.id !== f.win.id) return;
    // No area measured yet: the next measure (a focus or resize) makes it.
    if (fit.how === 'nosize') return;
    osFitted = size;
    // Made its shape, refused or not answered (shown at the size it has); not made its shape at
    // all, started once, as it is.
    if (fit.how !== 'skip' || !(current.value?.kind === 'window' && current.value.id === f.win.id && hasPicture.value)) show(f.win);
  };
  // The window that was live stops at once (its last picture kept), left at its box's shape
  // (keep): its frames, still coming while this one was made the right size, were drawn over this one.
  // Frames of the one before still being decoded are dropped before they are drawn (newPicture).
  // Stopped by the page: what the Mac answered of it is no answer of the same window put in
  // front again (its picture is started anew then).
  if (changed) { clearTimeout(osFitTimer);snapCurrent();link?.send({ t: 'stop', keep: true });started.value = null;choose(f.win);osWaitStart = f.win.id;resetView();hasPicture.value = false;osFitted = null;nextTick(refit);return; }
  if (osFitted && Math.abs(osFitted.width - f.rect.width) <= 2 && Math.abs(osFitted.height - f.rect.height) <= 2) { clearTimeout(osFitTimer);return; }
  clearTimeout(osFitTimer);
  osFitTimer = setTimeout(() => { if (osLive.value?.id === f.win.id) refit(); }, 600);
}
let osFitted = null, osWaitStart = null, osPick = null;
// Typing by touch on the desk: the window in front over the whole desk below its bar, with the
// key row, zoomed to the field as an app alone is; back in its window when the keyboard goes.
const osTyping = computed(() => appMode.value === 'os' && isTouch && keyboardOpen.value);
const osDesk = ref(null);
const osBox = computed(() => {
  const r = osTyping.value && osDesk.value ? { left: osDesk.value.left, top: osDesk.value.top + 54, width: osDesk.value.width, height: osDesk.value.height - 54 } : osLive.value?.rect;
  return r ? { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' } : null;
});
let osFitTimer = 0;
onBeforeUnmount(() => clearTimeout(osFitTimer));
let osTimer = 0;
// The desk's windows not in front, their pictures asked again every second (at most four,
// one asking at a time): each looks as it is now, not as it was when it was left.
let shotsAsked = 0, shotsTimer = 0;
onBeforeUnmount(() => clearInterval(shotsTimer));
function askShots() {
  if (appMode.value !== 'os' || document.visibilityState !== 'visible' || !link || Date.now() - shotsAsked < 4000) return;
  const behind = (deskRef.value?.behind?.() || []).filter((o) => items.value.some((w) => w.kind === 'window' && w.id === o.id && !w.minimized)).slice(0, 4);
  if (!behind.length) return;
  // As sharp as the box on this screen: up to 2400 wide where the Mac takes it (1200 before).
  const width = Math.min(macWideShots ? 2400 : 1200, Math.max(160, Math.round(Math.max(...behind.map((o) => o.width)) * (window.devicePixelRatio || 1))));
  shotsAsked = Date.now();
  link.send({ t: 'shots', ids: behind.map((o) => o.id), thumb: width });
}
let fromOs = false;
function goOs(waitOn) {
  goHome(waitOn);fromOs = false;
  clearInterval(shotsTimer);shotsTimer = setInterval(() => { if (appMode.value === 'os') askShots();else clearInterval(shotsTimer); }, 1000);
  // By touch, a finger on a window points where it is (the mode's switch is not on the desk).
  if (isTouch) mode.value = 'direct';
  appMode.value = 'os';osAllOpen.value = false;listAsked = 0;list();
  clearInterval(osTimer);osTimer = setInterval(() => { if (appMode.value === 'os' && document.visibilityState === 'visible') list();else if (appMode.value !== 'os') clearInterval(osTimer); }, 5000);
}
onBeforeUnmount(() => clearInterval(osTimer));
// waitOn (true, from leaveIfShown only): the window shown closed by itself, and the wait under
// way is kept. By the person's own hand the home ends it, as any other choice does.
function goHome(waitOn) {
  // Whatever was being opened or made its shape is let go: the home stays the home.
  newPick(null);deskBack.value = null;fitWait?.cancel();clearTimeout(noPicture);clearTimeout(fitTimer);clearTimeout(osFitTimer);
  snapCurrent();
  closeWindowViews();
  menuOpen.value = false;settingsOpen.value = false;switcherOpen.value = false;compose.value = false;panel.value = false;clipOpen.value = false;
  // Nothing is typed from the home: the field is left even when the keys' row was not open (a
  // computer's own keyboard, the field taken by a press in the picture).
  keyboardOpen.value = false;typing.value?.blur();fieldHeld = false;
  // A start still on its way is not shown when it answers, nor anything of its picture.
  choose(null);
  link?.send({ t: 'stop' });
  if (waitOn !== true) stopFollowing();
  current.value = null;hasPicture.value = false;fitSize = null;osLive.value = null;osWaitStart = null;
  appMode.value = 'home';
  list();link?.send({ t: 'apps' });if (macWindows.value) link?.send({ t: 'dock' });
}
// Left from CastpaneOS for the whole screen or a window alone: back goes back to it, not home.
// (Back on the desk the window that was shown alone is put in front again by the desk: no
// choice of another, so the Trash's window is still the Trash's there. From the whole screen
// there is none left to keep: going to it was a choice.)
function goBack(waitOn) { if (fromOs && osAvailable.value) { const bin = trashWindow;goOs(waitOn);trashWindow = bin; } else goHome(waitOn); }
function goDesktop() {
  // The whole screen is a choice: the Trash's window, still waited for, does not take its place
  // when it comes, and nothing is said of it once the wait would have ended.
  if (launchTitle) stopLaunch();
  newPick(null);fitWait?.cancel();clearTimeout(noPicture);clearTimeout(fitTimer);clearTimeout(osFitTimer);
  if (appMode.value !== 'desktop') fromOs = appMode.value === 'os' || (appMode.value === 'app' && fromOs);
  // A keyboard that came up by itself in a window is kept, now as if called up: the whole
  // screen takes none away by itself either.
  appMode.value = 'desktop';switcherOpen.value = false;autoOpened = false;
  mode.value = localGet('castpane-remote-mode') || 'direct';
  const d = items.value.find((x) => x.kind === 'display' && !x.all) || items.value[0];
  if (!d) return;
  show(d);
  groupKey.value = groups.value.find((g) => g.items.some((w) => w.kind === d.kind && w.id === d.id))?.key || groupKey.value;
}
const currentWindow = computed(() => items.value.find((x) => current.value && x.kind === 'window' && x.id === current.value.id) || null);
// This app on or off the list of those left at their own size (js/noFit.js).
// Both act on the window chosen last (one still being made its shape included), not only the
// one shown: turned off while another was opening, that one opens as it is.
function toggleNever() {
  menuOpen.value = false;
  const w = chosenWindow();if (!w) return;
  const on = !neverFits(w.bundle);
  setNever(w.bundle, w.app || w.title, on);
  if (on) unfitAndShow(w);else openWindow(w, true, undefined, true);
}
function toggleFit() {
  menuOpen.value = false;
  prefs.fit = prefs.fit === false;localSet('castpane-remote-prefs', JSON.stringify(prefs));
  const w = chosenWindow();
  if (!w) return;
  if (prefs.fit === false) unfitAndShow(w);else openWindow(w, true, undefined, true);
}
// The window put back at its own size, then shown as it is (a moment later, once the Mac has).
function unfitAndShow(w) {
  link?.send({ t: 'unfit' });fitSize = null;
  const p = samePick(w);
  setTimeout(() => { if (stillPicked(p)) show(w); }, 300);
}
// The area no longer the size its window was made (none made: as it was).
function areaMoved() {
  const r = area.value?.getBoundingClientRect();
  return !!(r && fitSize && (Math.abs(r.width - fitSize.width) >= 40 || Math.abs(r.height - fitSize.height) >= 40));
}
// The keyboard up or down changes the room the window has: made that shape again (once
// the size has settled), and its picture started again at it.
function refitSoon() {
  if (appMode.value !== 'app' || !fitSize || prefs.fit === false) return;
  clearTimeout(fitTimer);
  const p = { n: pick, link };
  fitTimer = setTimeout(async () => {
    // The window chosen last. Still opening (not the one shown yet): openWindow makes it the
    // area's size once its fit answers, not this, which would ask for the window before it.
    const r = area.value?.getBoundingClientRect(), w = chosenWindow();
    if (!stillPicked(p) || !r || !w || current.value?.kind !== 'window' || current.value.id !== w.id || !fitSize || appMode.value !== 'app' || !areaMoved()) return;
    const fit = await fitTo(w, p);
    if (stillPicked(p) && (fit.how === 'fitted' || fit.how === 'failed' || fit.how === 'sent')) {
      show(w);
      // Changed again while that size was on its way (back to the size before, say): made this
      // one too, once it has settled.
      if (areaMoved()) refitSoon();
    }
  }, 350);
}
// The bottom bar: sideways to the app used before (right) or after (left), up for the cards.
// Slid up, the app's picture follows the finger and shrinks toward a card, as an iPhone's does.
let bar = null, barAt = 0;
function barDown(e) { bar = { x: e.clientX, y: e.clientY };try { e.target.setPointerCapture(e.pointerId); } catch { /* gone */ } }
function shrinkArea(dx, dy) {
  const el = area.value;if (!el) return;
  const p = Math.min(1, Math.max(0, -dy / 320));
  el.style.transition = 'none';el.style.transformOrigin = '50% 100%';
  el.style.transform = p ? `translate(${dx * 0.4}px, ${dy * 0.35}px) scale(${1 - 0.42 * p})` : '';
  el.style.borderRadius = p ? `${Math.round(28 * p)}px` : '';
}
function unshrinkArea(animate) {
  const el = area.value;if (!el) return;
  el.style.transition = animate ? 'transform .25s cubic-bezier(.2,.8,.2,1), border-radius .25s' : 'none';
  el.style.transform = '';el.style.borderRadius = '';
}
function barMove(e) { if (bar) shrinkArea(e.clientX - bar.x, Math.min(0, e.clientY - bar.y)); }
// A gesture the browser took over: nothing happens (its point can be 0, 0 on an iPhone).
function barCancel() { bar = null;unshrinkArea(true); }
// The cards: the order as they opened, kept while they show (a list arriving meanwhile
// reordered them under the finger); as on an iPhone the app just left is last, in the
// middle, with those used before it to its left, grown in from the picture's size.
const switcherCards = ref([]), switcherPhase = ref(''), cardsEl = ref(null);
let phaseTimer = 0;
onBeforeUnmount(() => clearTimeout(phaseTimer));
// The cards of apps not opened since this page connected: the Mac's thumbnails asked for
// once more at a card's width (720), not the bar's 320.
const bigThumbs = reactive({});
let bigWanted = false;
async function openSwitcher() {
  snapCurrent();
  bigWanted = true;listAsked = Date.now();link?.send({ t: 'list', thumb: 720 });
  const now = current.value && recentWindows.value.find((w) => w.id === current.value.id);
  switcherCards.value = [...recentWindows.value.filter((w) => w !== now).reverse(), ...(now ? [now] : [])];
  switcherPhase.value = 'enter';switcherOpen.value = true;
  await nextTick();
  unshrinkArea(false);
  const here = current.value && cardsEl.value?.querySelector(`[data-id="${current.value.id}"]`);
  if (here) cardsEl.value.scrollLeft = here.offsetLeft - (cardsEl.value.clientWidth - here.offsetWidth) / 2;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    switcherPhase.value = 'settle';
    clearTimeout(phaseTimer);phaseTimer = setTimeout(() => { switcherPhase.value = ''; }, 320);
  }));
}
function barUp(e) {
  if (!bar) return;
  const dx = e.clientX - bar.x, dy = e.clientY - bar.y;bar = null;
  if (dy < -40 && -dy > Math.abs(dx)) { openSwitcher();return; }
  unshrinkArea(true);
  if (Math.abs(dx) < 40) return;
  const list = recentWindows.value;if (list.length < 2) return;
  const here = list.findIndex((w) => current.value && w.id === current.value.id);
  // Going through them in a row keeps the order, as an iPhone does; it settles on the last.
  barAt = here < 0 ? 0 : here;
  const next = list[(barAt + (dx > 0 ? 1 : list.length - 1)) % list.length];
  openWindow(next, true);
  clearTimeout(barSettle);barSettle = setTimeout(() => { if (current.value) used(current.value.id); }, 3000);
}
let barSettle = 0;
onBeforeUnmount(() => clearTimeout(barSettle));
// A card slid up closes its window on the Mac; a tap opens it.
let card = null;
// Sideways is the browser's scroll through the cards: only a slide mostly upward moves a card.
// Held half a second without moving: its menu (縮到 Dock, 關閉視窗, 結束 App) instead of a tap.
let cardHold = 0;
const cardMenu = ref(null);
watch(switcherOpen, (open) => { if (!open) cardMenu.value = null; });
function cardDown(e, w) {
  card = { id: w.id, x: e.clientX, y: e.clientY, moved: 0 };
  clearTimeout(cardHold);
  const el = e.currentTarget;
  cardHold = setTimeout(() => {
    if (!card || card.id !== w.id || card.moved >= 10) return;
    card = null;
    const box = el.getBoundingClientRect(), stage = cardsEl.value?.closest('.remote-switcher')?.getBoundingClientRect() || { left: 0, top: 0, width: innerWidth, height: innerHeight };
    cardMenu.value = { w, x: Math.max(8, Math.min(box.left - stage.left + 12, stage.width - 228)), y: Math.min(box.bottom - stage.top + 8, stage.height - 160) };
  }, 500);
}
onBeforeUnmount(() => clearTimeout(cardHold));
function cardMove(e, w) {
  if (!card || card.id !== w.id) return;
  const dx = e.clientX - card.x, dy = e.clientY - card.y;
  card.moved = Math.max(card.moved, Math.abs(dx), Math.abs(dy));
  if (-dy > Math.abs(dx)) cardSwipe[w.id] = Math.min(0, dy);
}
// The browser took the touch for its scroll: neither a tap nor a close (its point can be 0, 0).
function cardCancel(w) { card = null;clearTimeout(cardHold);delete cardSwipe[w.id]; }
function cardUp(e, w) {
  clearTimeout(cardHold);
  if (!card || card.id !== w.id) return;
  const dx = e.clientX - card.x, dy = e.clientY - card.y, moved = card.moved;card = null;
  if (dy < -120 && -dy > Math.abs(dx)) { closeWindow(w);delete cardSwipe[w.id];return; }
  delete cardSwipe[w.id];
  if (moved < 10) openWindow(w);
}
// From the left edge, a finger slid right goes back to the home, as an iPhone's back.
let edge = null;
function edgeDown(e) {
  if (appMode.value !== 'app' || e.pointerType === 'mouse' || !area.value) return false;
  if (e.clientX - area.value.getBoundingClientRect().left > 18) return false;
  edge = { id: e.pointerId, x: e.clientX, y: e.clientY };
  return true;
}
function edgeUp(e) { const g = edge;edge = null;if (g && e.clientX - g.x > 70 && Math.abs(e.clientY - g.y) < 80) goHome(); }

// ---- clipboard ----
const toast = (text) => f7.toast.create({ text, closeTimeout: 2200 }).open();
// One clipboard request at a time, on the connection it was asked on (l), which it answers to
// only while that connection is the one shown. clipOut: the requests whose answer has not come,
// oldest first, the one waited for (clipPending) and any given up on (no answer in time): a late
// answer is taken for its own request and nothing else.
// A Mac that says so (status numbered, learned again on each way to it) gives each answer its
// request's number back: an answer is that request's only. One from before answers with none:
// an answer is the oldest request's of its kind still owed, and while any is owed no other is sent
// (however long that takes: a time would only guess). A numbered request answered without its
// number (a server on the way that drops numbers) cannot be told from another: nothing is done
// with it, and numbers are not used again until the Mac says so on that way.
let clipPending = null, clipOut = [], clipNo = 0, clipDialog = null;
const CLIP_KIND = { clipboard: 'get', 'clipboard-set': 'set' };
// An answer still owed stands in the way of a new request: always without numbers, and with
// them while one sent without is owed.
const clipOwedBlocks = () => clipOut.length > 0 && (!macNumbered || clipOut.some((e) => !e.n));
function clipRequest(kind, msg, ms, l = link) {
  if (!l || link !== l) return Promise.resolve({ how: 'closed' });
  if (clipPending) return Promise.resolve({ how: 'busy' });
  if (clipOwedBlocks()) return Promise.resolve({ how: 'waiting' });
  const n = macNumbered ? (clipNo = clipNo % 2147483647 + 1) : 0;
  return new Promise((resolve) => {
    const entry = { kind, link: l, n };
    entry.settle = (how, m = null) => {
      if (clipPending !== entry) return;
      clearTimeout(entry.timer);clipPending = null;
      // Answered, but the connection is another by now: not this one's.
      resolve({ how: how !== 'closed' && link !== l ? 'closed' : how, m });
    };
    // Given up on: it stays owed (clipOut), so its answer, if it comes, is known for its own.
    entry.timer = setTimeout(() => entry.settle('timeout'), ms);
    clipPending = entry;clipOut.push(entry);
    l.send(n ? { ...msg, n } : msg);
  });
}
// An answer from the Mac (or the server's busy): true when it was a request's or a late one
// (handled here), false when nothing asked for it.
function clipAnswer(type, msg) {
  const n = Number.isInteger(msg?.n) && msg.n > 0 ? msg.n : 0;
  // Without a number, once numbers are known to come on this way: only a request sent without.
  const ofKind = (e) => (type === 'busy' || CLIP_KIND[type] === e.kind) && (n || type === 'busy' || !numbersSeen || !e.n);
  const e = n ? clipOut.find((x) => x.n === n) : clipOut.find(ofKind);
  if (n && e && type !== 'busy' && ofKind(e)) numbersSeen = true;
  // Nothing owed it: a stray of another kind is dropped; one with nothing asked at all is said.
  if (!e || !ofKind(e)) return !!n || clipOut.length > 0;
  clipOut.splice(clipOut.indexOf(e), 1);
  // A numbered request's answer without its number: numbers are dropped on the way. A busy with
  // none is the server's own refusal of a message too large to read, which says nothing of that.
  const unsure = e.n && !n && type !== 'busy';
  if (unsure) macNumbered = false;
  // Given up on: its late answer, taken for nothing.
  if (e !== clipPending) return true;
  if (unsure) e.settle('unsure');
  else if (type === 'busy') e.settle('busy');
  else if (e.kind === 'get') e.settle('answer', msg);
  else e.settle('set');
  return true;
}
const clipTooSoon = (how) => toast(how === 'waiting' ? ct('Mac 還沒回應上一次的剪貼簿要求，請稍後再試或重新連線') : ct('太快了，請等一秒再試'));
// The Mac's answer to clipboard-get, or a rejection (busy, closed, or after five seconds).
async function askClipboard() {
  const r = await clipRequest('get', { t: 'clipboard-get' }, 5000);
  if (r.how !== 'answer') throw new Error(r.how);
  return r.m;
}
async function copyFromMac() {
  clipOpen.value = false;
  // The connection it was pressed on: the Mac's text and what is said of it stay with it (this
  // device's clipboard may answer after another Mac is shown).
  const l = link;
  if (!l) return;
  const answer = askClipboard();
  const textOf = (m) => { if (link !== l) throw new Error('closed');if (m.concealed || m.empty || !m.s) throw new Error('no text');return m.s; };
  try {
    // Written in the tap itself, with the text still on its way: what Safari allows.
    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) await navigator.clipboard.write([new ClipboardItem({ 'text/plain': answer.then((m) => new Blob([textOf(m)], { type: 'text/plain' })) })]);
    else await navigator.clipboard.writeText(textOf(await answer));
    const m = await answer;
    if (link !== l) return;
    toast(m.truncated ? ct('已拷貝 Mac 的剪貼簿（太長，只拷了前面 100 000 字）') : ct('已拷貝 Mac 的剪貼簿'));
  } catch {
    let m = null, why = '';
    try { m = await answer; } catch (e) { why = e.message; }
    if (why === 'closed' || link !== l) return;
    if (why === 'busy' || why === 'waiting') return clipTooSoon(why);
    if (why === 'unsure') return toast(ct('無法確認 Mac 的回覆，請再試一次'));
    if (!m) return toast(ct('Mac 沒有回應，請再試一次'));
    if (m.notAllowed) return f7.dialog.alert(ct('這台 Mac 還沒允許從遠端讀剪貼簿。請在 Mac 上打開 Castpane 的 Settings › General，按「Clipboard from afar」旁的「Allow…」，再到「系統設定 › 隱私權與安全性」的貼上權限，把 Castpane 設為允許。'));
    if (m.denied) return toast(ct('這台 Mac 設定不允許 Castpane 讀剪貼簿'));
    if (m.concealed) return toast(ct('Mac 剪貼簿裡是密碼工具標為隱藏的內容，不會傳出'));
    if (m.error) return toast(ct('Mac 的剪貼簿內容無法傳出'));
    if (m.truncated && !m.s) return toast(ct('Mac 剪貼簿的內容太長，無法傳出'));
    if (m.empty || !m.s) return toast(ct('Mac 的剪貼簿裡沒有文字'));
    // This browser would not take it: the text, to copy by hand.
    // Closed with its connection (endOps).
    const d = clipDialog = f7.dialog.create({ title: ct('Mac 的剪貼簿'), content: '<textarea class="remote-clip-text" readonly></textarea>', buttons: [{ text: ct('關閉') }] }).open();
    const area = d.el.querySelector('.remote-clip-text');
    if (area) area.value = m.s;
  }
}
// What this device copied, pasted where the Mac's cursor is in one press: it goes on the
// Mac's clipboard, then ⌘V. Putting it there and pressing ⌘V were two steps, the first
// easily mistaken for the other button.
async function pasteToMac() {
  clipOpen.value = false;
  // The connection it was pressed on: one ended meanwhile (another Mac, left, reconnected)
  // gets none of it.
  const l = link;
  // Nothing to take it when pressed: nothing is read, asked or pasted, now or once there is
  // (the same window started while this device's clipboard was being read).
  if (!l || !live.value) return;
  let s = null;
  const was = pick;
  try { s = await navigator.clipboard.readText(); } catch { /* refused or not there */ }
  // Another window chosen while this device's clipboard was read: not pasted there.
  if (link !== l || pick !== was) return;
  // This browser would not read it: a field to paste into.
  const job = Object.assign(pasteJob(l, false), { pick: was });
  if (s === null) return f7.dialog.prompt(ct('貼上要送到 Mac 游標位置的文字。'), ct('貼到 Mac 游標'), (v) => { if (jobLive(job)) pasteAtCursor(v, false, l, job); });
  pasteAtCursor(s, false, l, job);
}
// True once ⌘V went: only after the Mac said the text is on its clipboard. Otherwise ⌘V
// would paste whatever was there before, into a terminal perhaps, where it runs.
// l: the connection it is for (the one shown when it was asked); another by now gets nothing.
// job: what it is for (pasteJob): from the typing field unless said (the clipboard's button, the
// pencil's card); left, replaced, another window chosen or the connection ended by the time the
// Mac has the text: no ⌘V.
async function pasteAtCursor(v, quiet = false, l = link, job = pasteJob(l)) {
  try {
    if (!l || link !== l || !live.value) return false;
    if (!v) { if (!quiet) toast(ct('這台裝置的剪貼簿裡沒有文字'));return false; }
    if (v.length > 100000) { toast(ct('文字太長，最多 100 000 字'));return false; }
    if (!v.isWellFormed()) v = v.toWellFormed();
    const how = await putOnMac(v, l);
    if (how !== 'set') { pasteRefused(how);return false; }
    if (!jobLive(job)) return false;
    return pasteKey(['meta'], l);
  } finally { fieldJobs.delete(job); }
}
// Why nothing was pasted. A connection ended meanwhile says nothing: the page has left it.
function pasteRefused(how) {
  if (how === 'busy' || how === 'waiting') clipTooSoon(how);
  else if (how === 'unsure') toast(ct('無法確認 Mac 的回覆，沒有貼上，請再試一次'));
  else if (how !== 'closed') toast(ct('Mac 沒有回應，沒有貼上'));
}
// The Mac says when the text is on its clipboard; ⌘V waits for that (at most 2 s), and goes
// only by the connection that asked. Resolves to 'set' (it is there), 'busy' (refused: a
// second within the second, or another clipboard request on its way), 'waiting' (one given
// up on may still answer), 'timeout' (no answer in 2 s) or 'closed' (that connection ended).
async function putOnMac(s, l = link) {
  return (await clipRequest('set', { t: 'clipboard-set', s }, 2000, l)).how;
}
// ⌘V on this computer's keyboard pasted the Mac's own clipboard, not what was just copied
// here. The browser's paste now brings this computer's
// text: it goes on the Mac's clipboard first, then ⌘V. A paste with no text, or none at
// all, still sends ⌘V, for what the Mac has copied itself.
// vPress: the ⌘V pressed here, { mods, link, field, state, cancelled } (the connection and the
// field it was pressed on). Its text comes by whichever event the browser gives (paste,
// beforeinput, or straight into the field), the first that carries some; or none comes in
// 300 ms, and ⌘V goes alone (the Mac's own clipboard). Pasted once either way: state 'waiting'
// until then, 'taken' while its text goes to the Mac, 'done' after. What still comes of it after
// that (its text by a second event, or late, after the 300 ms) pastes nothing, for GESTURE_TAIL
// once it is done: a paste then cannot be told from that late text, and a second paste is worse
// than none. A new ⌘V starts its own. Left (the field, the connection), it is cancelled: its
// text, if it is on its way to the Mac, is not pasted. Pressed with nothing to take it (a window
// still being opened), it is cancelled from the start: its text and its 300 ms come to nothing
// even if that window has started by then (⌘V alone would paste what the Mac held before), and
// what comes of it is still taken as its own, not as a paste of its own.
const GESTURE_TAIL = 1500;
let vPress = null, gestureTimer = 0;
// Every paste on its way (its text going to the Mac, its ⌘V and Return to follow), with the
// connection, the choice of window or screen (pick) and, from the typing field, the field it came
// from: ⌘V and Return go only while all of these are still so. fieldJobs: those from the typing
// field (⌘V presses among them), all let go when the field is left (blur, endGesture), not only
// the newest: a second ⌘V refused while the first one's text was on its way ended nothing.
const fieldJobs = new Set();
function pasteJob(l = link, fromField = true) {
  const j = { link: l, field: fromField ? typing.value : null, pick, cancelled: false };
  if (fromField) fieldJobs.add(j);
  return j;
}
const jobLive = (j) => !!j && !j.cancelled && j.link === link && j.pick === pick && live.value && (!j.field || j.field === typing.value);
function endGesture() {
  const g = vPress;vPress = null;clearTimeout(gestureTimer);if (g) g.cancelled = true;
  for (const j of fieldJobs) j.cancelled = true;
  fieldJobs.clear();
}
const gestureLive = jobLive;
function gestureDone(g) {
  g.state = 'done';clearTimeout(gestureTimer);
  gestureTimer = setTimeout(() => { if (vPress === g) vPress = null; }, GESTURE_TAIL);
}
function startGesture(mods) {
  // The one before, its text perhaps still on its way to the Mac, is not cancelled by this one.
  vPress = null;clearTimeout(gestureTimer);
  const g = vPress = Object.assign(pasteJob(), { mods, state: 'waiting', cancelled: !live.value });
  gestureTimer = setTimeout(() => {
    if (vPress !== g || g.state !== 'waiting') return;
    // Its text come into the field by a way nothing took it from (an input method's): that
    // text, not ⌘V alone, which would paste what the Mac held before.
    const left = g.field && g.field === typing.value ? g.field.value : '';
    // Taken out of the field even when this ⌘V can paste nothing: left there, it would go as
    // typed with whatever is typed next, or as the text of the next ⌘V.
    if (left) { g.field.value = '';if (gestureLive(g)) { gestureText(left);return; } }
    g.state = 'taken';fieldJobs.delete(g);
    if (gestureLive(g)) pasteKey(g.mods, g.link);
    gestureDone(g);
  }, 300);
}
// Text that came while a ⌘V is in hand: true when it was that ⌘V's (taken, or let go as a second
// or late copy of its text). Empty, it says nothing: its text, or the 300 ms, still decide.
function gestureText(s) {
  const g = vPress;
  if (!g) return false;
  if (g.state !== 'waiting' || !gestureLive(g) || !s) return true;
  g.state = 'taken';clearTimeout(gestureTimer);
  g.job = pasteWith(s, g);
  return true;
}
// Text from here for the ⌘V g: on the Mac's clipboard first, then ⌘V by g's connection, if g is
// still the one in hand (not left meanwhile).
async function pasteWith(s, g) {
  try {
    if (s.length > 100000) return toast(ct('文字太長，最多 100 000 字'));
    // Text from here: ⌘V only once the Mac has it, by the same connection. Without that it would
    // paste what the Mac held before, into a terminal perhaps.
    if (!s.isWellFormed()) s = s.toWellFormed();
    const how = await putOnMac(s, g.link);
    if (how !== 'set') return pasteRefused(how);
    if (gestureLive(g)) pasteKey(g.mods, g.link);
  } finally { fieldJobs.delete(g);if (vPress === g) gestureDone(g); }
}
// But something copied on the Mac is what a paste means while this page keeps the focus: this
// computer's clipboard still held the older text, which went over it.
// Away from the page, this computer may have copied something newer. Both are the connection's
// own (endOps): what one Mac copied says nothing about the next.
let macCopied = false, macPasted = 0;
const leftPage = () => { macCopied = false; };
if (typeof window !== 'undefined') { window.addEventListener('blur', leftPage);onBeforeUnmount(() => window.removeEventListener('blur', leftPage)); }
// What the Mac copied comes here too, where the Mac allows it to be read. A browser that
// refuses keeps its own, quietly.
async function bringClipboard() {
  if (clipPending || clipOwedBlocks()) return;
  const l = link;
  try {
    const m = await askClipboard();
    if (link !== l) return;
    if (m.s && !m.truncated && !m.concealed) await navigator.clipboard.writeText(m.s);
  } catch { /* not allowed, too soon, or refused */ }
}
// ⌘V by the connection l, while it is still the one shown: true when it went.
function pasteKey(m, l = link) {
  if (!l || link !== l) return false;
  l.send({ t: 'key', code: 'KeyV', down: true, mods: m });l.send({ t: 'key', code: 'KeyV', down: false, mods: m });releaseMods();
  return true;
}
async function pasteFromHere(e) {
  // Only the typing field shown now: one left from before (another connection's) pastes nothing.
  if (!fromField(e)) return e.preventDefault?.();
  // The ⌘V in hand's text (or a second or late copy of it).
  if (vPress) { const g = vPress;e.preventDefault();gestureText(e.clipboardData?.getData('text/plain') || '');return g.job; }
  // A paste with no ⌘V behind it (the iPhone keyboard's paste, a menu's): what it carries
  // goes to where the Mac's cursor is.
  {
    // The ⌘V that pasted what the Mac copied: this computer's older text stays out of it.
    if (Date.now() - macPasted < 500) return e.preventDefault();
    const s = e.clipboardData?.getData('text/plain') || '';
    if (!s) return;
    e.preventDefault();
    return pasteAtCursor(s, true);
  }
}
// Return makes a new line; with a hardware keyboard ⌘ or Ctrl+Return sends (the round button
// too), except while the input method is still choosing characters.
// The card's own field only: one taken away (another connection's card, kept by the browser)
// sends nothing and writes into nothing.
const fromCard = (e) => !e?.currentTarget || e.currentTarget === composeField.value;
function composeInput(e) {
  if (!fromCard(e) || e.isComposing) return;
  composeText.value = e.currentTarget ? e.currentTarget.value : e.target?.value ?? composeText.value;
  growCompose();
}
function composeKey(e) {
  if (!fromCard(e)) { if (e.key === 'Enter') e.preventDefault?.();return; }
  if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229 || !(e.metaKey || e.ctrlKey)) return;
  e.preventDefault();sendCompose();
}
function compositionStart(e) { if (fromField(e)) composing = typing.value; }
function compositionEnd(e) { if (!fromField(e)) return;composing = null;sendText(e.data || '');if (typing.value) typing.value.value = ''; }
const sentDown = new Set();
// A keyboard not made for a Mac (Windows, Linux): Ctrl is where its shortcuts are, so it
// goes as ⌘ and the Windows key as ⌃, Ctrl+R as ⌘R; F5, which reloads there, as ⌘R too.
const otherKeyboard = typeof navigator !== 'undefined' && !/Mac|iPhone|iPad|iPod/.test(navigator.platform || '');
// A hardware keyboard: shortcuts and keys that type nothing go as keys; what types
// text goes through beforeinput, so input methods work.
function keyDown(e) {
  if (!fromField(e) || e.isComposing || e.key === 'Process' || e.keyCode === 229) return;
  const special = e.key.length > 1 && e.key !== 'Unidentified';
  const meta = otherKeyboard ? e.ctrlKey : e.metaKey, ctrl = otherKeyboard ? e.metaKey : e.ctrlKey;
  if (otherKeyboard && e.code === 'F5' && !meta && !ctrl && !e.altKey && !e.shiftKey) {
    e.preventDefault();
    link?.send({ t: 'key', code: 'KeyR', down: true, mods: ['meta'] });link?.send({ t: 'key', code: 'KeyR', down: false, mods: ['meta'] });
    return;
  }
  const habit = otherKeyboard && otherKeyboardKey({ code: e.code, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, win: e.metaKey });
  if (habit) {
    e.preventDefault();
    const m = [...habit.mods];
    for (const x of held) if (!m.includes(x)) m.push(x);
    link?.send({ t: 'key', code: habit.code, down: true, mods: m });link?.send({ t: 'key', code: habit.code, down: false, mods: m });releaseMods();
    return;
  }
  // (Pressed with no picture to take it, it copied nothing there.)
  if (meta && (e.code === 'KeyC' || e.code === 'KeyX') && !ctrl && !e.altKey && live.value) macCopied = true;
  // ⌘V held: pasted once, when first pressed (its text checked and on the Mac first); the
  // keyboard's repeats are not more pastes, nor a ⌘V of their own that skips that.
  if (meta && e.code === 'KeyV' && !ctrl && !e.altKey && e.repeat) { e.preventDefault();return; }
  if (meta && e.code === 'KeyV' && !ctrl && !e.altKey && !e.repeat && macCopied) {
    e.preventDefault();macPasted = Date.now();endGesture();
    pasteKey(e.shiftKey ? ['shift', 'meta'] : ['meta']);
    return;
  }
  if (meta && e.code === 'KeyV' && !ctrl && !e.altKey && !e.repeat) {
    startGesture(e.shiftKey ? ['shift', 'meta'] : ['meta']);
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey || special) {
    if (['Meta', 'Control', 'Alt', 'Shift', 'CapsLock'].includes(e.key)) return;
    e.preventDefault();
    const m = [e.shiftKey && 'shift', ctrl && 'ctrl', e.altKey && 'alt', meta && 'meta'].filter(Boolean);
    for (const x of held) if (!m.includes(x)) m.push(x);
    link?.send({ t: 'key', code: e.code, down: true, mods: m });sentDown.add(e.code);
  }
}
// Leaving the field lets go of what the computer's keyboard held there.
// So does a press in the row of keys: it closed the keyboard it sits on.
let rowPress = false;
function rowRelease() { setTimeout(() => { rowPress = false; }, 300); }
function typingBlur(e) {
  if (!fromField(e) || askingKeyboard) return;
  // A press on the pointer's ring keeps the keyboard where it is.
  if ((ringPress || (rowPress && !compose.value && !panel.value)) && keyboardOpen.value) { setTimeout(() => typing.value?.focus({ preventScroll: true }), 0);return; }
  // On a computer the row stays until its button closes it: the keyboard there isn't going anywhere.
  if (isTouch) keyboardOpen.value = false;
  fieldLeft();
}
function fieldLeft() {
  for (const code of sentDown) link?.send({ t: 'key', code, down: false, mods: [] });
  sentDown.clear();
  // A ⌘V in hand: not pasted once the field has gone (its text, if on its way, neither).
  endGesture();
}
function keyUp(e) {
  if (!fromField(e) || !sentDown.has(e.code)) return;
  sentDown.delete(e.code);
  link?.send({ t: 'key', code: e.code, down: false, mods: [] });releaseMods();
}
</script>
<style>
.remote-note {font-size:13px;line-height:1.5;color:var(--dp-color-text-secondary,#8e8e93);margin:12px calc(var(--f7-block-padding-horizontal,16px) + 16px);}
.remote-error {color:#ff453a;}
.remote-busy {display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;}
.remote-busy .remote-pill {flex:none;}
.remote-busy .remote-pill:disabled {opacity:.4;cursor:default;}
.remote-standin {margin-left:var(--f7-block-padding-horizontal,16px);margin-right:var(--f7-block-padding-horizontal,16px);display:flex;gap:10px;align-items:flex-start;font-size:14px;line-height:1.5;padding:12px 14px;border-radius:14px;background:rgba(255,159,10,.14);}
.remote-standin .icon {color:#ff9f0a;flex:none;margin-top:1px;}
.remote-tiles {display:flex;flex-wrap:wrap;gap:16px;padding:0 var(--f7-block-padding-horizontal,16px);}
/* The tab pages' centred column starts at 1024px (skin.css); the tiles join it there, so they line up with the title and the note. */
@media (min-width:1024px){.remote-tiles{max-width:min(828px,calc(100% - 32px));margin:0 auto;padding:0;box-sizing:border-box;}}
.remote-tile {width:min(260px,calc((100vw - 2 * var(--f7-block-padding-horizontal,16px) - 16px) / 2));background:var(--f7-list-bg-color,#1f1f21);border:0;border-radius:20px;padding:10px;color:inherit;text-align:left;cursor:pointer;}
.remote-tile.disabled {opacity:.5;cursor:default;}
.remote-tile-wrap {position:relative;}
.remote-tile-remove {position:absolute;top:16px;right:16px;width:26px;height:26px;border-radius:13px;border:0;background:rgba(0,0,0,.6);color:#fff;display:flex;align-items:center;justify-content:center;cursor:pointer;}
.remote-tile.add .remote-tile-shot {background:rgba(255,255,255,.04);border:1.5px dashed rgba(142,142,147,.5);box-sizing:border-box;}
.remote-join ol {margin:0 0 10px;padding-left:20px;text-align:left;font-size:14px;line-height:1.5;}
.remote-join-label {font-size:12px;color:#8e8e93;margin-top:8px;text-align:left;}
.remote-join-value {font-size:15px;font-weight:600;text-align:left;word-break:break-all;-webkit-user-select:text;user-select:text;}
.remote-join-value.code {font-size:24px;letter-spacing:2px;font-variant-numeric:tabular-nums;}
.remote-join-note {font-size:12px;color:#8e8e93;margin-top:10px;text-align:left;}
.remote-tile-shot {aspect-ratio:16/10;border-radius:12px;background:#000;display:flex;align-items:center;justify-content:center;overflow:hidden;color:#8e8e93;}
.remote-tile-shot img {width:100%;height:100%;object-fit:cover;}
.remote-tile-name {margin-top:8px;font-weight:600;font-size:15px;}
/* Every tile the same height: the line under the name kept when there is nothing to say. */
.remote-tile-sub {min-height:1.4em;line-height:1.4;font-size:12px;color:var(--dp-color-text-secondary,#8e8e93);}
.remote-tile-name {line-height:1.3;}
.remote-stage {-webkit-touch-callout:none;position:fixed;inset:0;z-index:12000;background:#000;display:flex;flex-direction:column;color:#fff;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);box-sizing:border-box;box-shadow:0 100vh 0 100vh #000;user-select:none;-webkit-user-select:none;}
.remote-desks {display:flex;gap:6px;overflow-x:auto;scrollbar-width:none;padding:6px 8px 0;background:rgba(28,28,30,.96);}
.remote-desks::-webkit-scrollbar {display:none;}
.remote-stage .remote-desk {flex:0 0 auto;display:inline-flex;align-items:center;gap:5px;width:auto;margin:0;padding:5px 10px;border-radius:14px;border:1px solid transparent;background:rgba(255,255,255,.08);color:#ddd;font-size:12px;white-space:nowrap;cursor:pointer;}
.remote-stage .remote-desk.current::before {content:'';width:6px;height:6px;border-radius:3px;background:#30d158;}
.remote-stage .remote-desk.active {background:rgba(10,132,255,.25);border-color:#0a84ff;color:#fff;}
.remote-desk-count {font-size:10px;color:#8e8e93;}
.remote-bar {display:flex;align-items:center;gap:8px;padding:6px 8px;background:rgba(28,28,30,.96);border-bottom:1px solid rgba(255,255,255,.08);}
.remote-thumbs {flex:1;display:flex;gap:6px;overflow-x:auto;scrollbar-width:none;}
.remote-thumbs::-webkit-scrollbar {display:none;}
.remote-thumb {flex:0 0 auto;display:flex;flex-direction:column;align-items:center;gap:3px;width:84px;padding:4px;border-radius:10px;border:1px solid transparent;background:rgba(255,255,255,.06);color:#ddd;font-size:11px;cursor:pointer;}
.remote-thumb img {width:76px;height:44px;object-fit:cover;border-radius:6px;background:#111;}
.remote-thumb span {max-width:76px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.remote-thumb {position:relative;}
.remote-rail {position:absolute;right:0;bottom:0;z-index:1;width:172px;box-sizing:border-box;display:flex;flex-direction:column;gap:8px;padding:8px;overflow-y:auto;scrollbar-width:none;background:rgba(28,28,30,.96);border-left:1px solid rgba(255,255,255,.08);}
.remote-rail::-webkit-scrollbar {display:none;}
.remote-rail .remote-thumb {width:100%;box-sizing:border-box;}
.remote-rail .remote-thumb img {width:100%;height:auto;aspect-ratio:16/10;}
.remote-rail .remote-thumb span {max-width:100%;}
.remote-stage .remote-rail .remote-desk {justify-content:space-between;width:100%;box-sizing:border-box;}
.remote-rail .remote-desk.active {border-color:#0a84ff;}
.remote-rail.auto {transition:transform .22s cubic-bezier(.2,.8,.2,1);box-shadow:-10px 0 30px rgba(0,0,0,.5);}
.remote-rail.auto.out {transform:translateX(calc(100% - 10px));}
.remote-rail-top {flex:0 0 auto;display:flex;align-items:center;justify-content:space-between;gap:6px;color:#8e8e93;font-size:12px;font-weight:600;}
.remote-stage .remote-rail .rail-fold {width:28px;height:28px;border-radius:14px;}
/* The same handle as the Dock's at the left edge, mirrored. */
.remote-stage .remote-rail-handle {position:absolute;right:0;top:50%;z-index:12;width:14px;height:72px;margin:-36px 0 0;padding:0;border:0;border-radius:8px 0 0 8px;background:rgba(255,255,255,.14);display:flex;align-items:center;justify-content:center;cursor:pointer;}
.remote-rail-handle span {width:4px;height:32px;border-radius:2px;background:rgba(255,255,255,.6);}
.remote-stage .remote-rail .remote-rail-group {justify-content:flex-start;gap:6px;flex:0 0 auto;}
.remote-rail-label {flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;text-align:left;}
/* Everything under the bar leaves the rail its room. */
.remote-area.beside-rail, .remote-keys.beside-rail, .remote-compose.beside-rail, .remote-clip.beside-rail, .remote-panel.beside-rail {margin-right:172px;}
.remote-compose.beside-rail {margin-right:184px;}
.remote-away {position:absolute;top:6px;left:6px;font-size:9px;line-height:1;padding:2px 4px;border-radius:4px;background:rgba(0,0,0,.7);color:#ffd60a;}
.remote-thumb.active {border-color:#0a84ff;background:rgba(10,132,255,.18);color:#fff;}
.remote-actions {display:flex;gap:4px;}
.remote-btn {width:36px;height:36px;border-radius:18px;border:0;background:rgba(255,255,255,.1);color:#fff;display:flex;align-items:center;justify-content:center;cursor:pointer;}
.remote-btn.on {background:#0a84ff;}
.remote-btn.hint {box-shadow:0 0 0 2px #0a84ff;animation:remote-hint 1.2s ease-in-out infinite;}
@keyframes remote-hint {50% {box-shadow:0 0 0 5px rgba(10,132,255,.35);}}
.remote-btn.danger {background:rgba(255,69,58,.25);color:#ff6961;}
.remote-area {position:relative;flex:1;min-height:0;touch-action:none;overflow:hidden;}
/* CastpaneOS: the live picture over the window in front (components/CastpaneDesk.vue). */
.remote-stage .remote-area.cp-live {position:fixed;z-index:8999;flex:none;border-radius:0 0 12px 12px;background:#1c1c1e;}
/* Until its live picture comes, the window's last picture (or the Mac's) shows through, with a
   small "connecting" over it rather than a dark box. */
.remote-dock-menu-layer {position:fixed;inset:0;z-index:9700;}
.remote-home-menu.remote-dock-menu {position:fixed;}
.remote-stage .remote-area.cp-live.cp-waiting {background:transparent;}
/* Over the desk's Dock as well (its taps are the Mac's while typing). */
.remote-stage .remote-area.cp-live.cp-typing {z-index:9100;border-radius:0;background:#000;}
.remote-stage .remote-area.cp-live.cp-waiting .remote-notice {top:auto;bottom:14px;left:50%;right:auto;transform:translateX(-50%);height:auto;flex-direction:row;gap:8px;padding:6px 12px;border-radius:16px;background:rgba(0,0,0,.6);-webkit-backdrop-filter:blur(10px);backdrop-filter:blur(10px);}
.remote-stage .remote-area.cp-live.cp-waiting .remote-notice p {margin:0;font-size:12px;}
.remote-canvas {width:100%;height:100%;object-fit:contain;display:block;cursor:default;transform-origin:0 0;}
.remote-canvas.smooth {transition:transform .28s cubic-bezier(.2, .8, .2, 1);}
.remote-btn.zoom {font-size:12px;font-weight:600;}
.remote-canvas.hidden {visibility:hidden;}
.remote-locked {position:fixed;left:50%;transform:translateX(-50%);top:calc(env(safe-area-inset-top) + 76px);z-index:25;display:flex;align-items:center;gap:8px;padding:6px 6px 6px 14px;border-radius:20px;background:rgba(255,159,10,.95);color:#000;font-size:14px;white-space:nowrap;}
.remote-locked.under {z-index:1;}
.remote-stage .remote-locked-open {width:auto;height:30px;margin:0;padding:0 12px;border:0;border-radius:15px;background:rgba(0,0,0,.8);color:#fff;font-size:13px;cursor:pointer;}
.remote-unlock {position:fixed;inset:0;z-index:40;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(0,0,0,.55);}
.remote-unlock-box {width:100%;max-width:340px;box-sizing:border-box;display:flex;flex-direction:column;align-items:center;gap:10px;padding:22px 18px 16px;border-radius:16px;background:rgba(40,40,44,.98);color:#fff;text-align:center;}
.remote-unlock-title {font-size:17px;font-weight:600;}
.remote-unlock-box p {margin:0;font-size:13px;line-height:1.5;color:#bbb;}
.remote-unlock-box p.remote-unlock-error {color:#ff6b60;}
.remote-stage .remote-unlock-field {width:100%;height:40px;box-sizing:border-box;padding:0 14px;border-radius:10px;border:0;background:rgba(255,255,255,.12);color:#fff;font-size:16px;}
.remote-unlock-buttons {display:flex;gap:10px;width:100%;margin-top:4px;}
.remote-stage .remote-unlock-later, .remote-stage .remote-unlock-go {flex:1;width:auto;height:40px;margin:0;padding:0;border:0;border-radius:10px;font-size:15px;cursor:pointer;}
.remote-stage .remote-unlock-later {background:rgba(255,255,255,.12);color:#fff;}
.remote-stage .remote-unlock-go {background:#0a84ff;color:#fff;}
.remote-stage .remote-unlock-go:disabled {opacity:.5;}
.remote-notice {position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;text-align:center;padding:24px;background:rgba(0,0,0,.6);font-size:14px;line-height:1.5;}
.remote-notice p {max-width:520px;margin:0;}
.remote-small {font-size:12px;color:#aaa;}
.remote-stage .auto-now {margin:4px 0 0;color:#30d158;}
.remote-pill {border:0;border-radius:18px;padding:8px 16px;background:#0a84ff;color:#fff;font-size:14px;cursor:pointer;}
.remote-arrow {position:absolute;pointer-events:none;transform:translate(-2px,-2px);filter:drop-shadow(0 1px 2px rgba(0,0,0,.6));z-index:1;}
/* Faint while untouched: zoomed in, it sat over the lines being read. Full while a finger is on it. */
.remote-ring {-webkit-touch-callout:none;-webkit-user-select:none;user-select:none;position:absolute;width:68px;height:68px;margin:-34px 0 0 -34px;border-radius:50%;border:2.5px solid rgba(255,255,255,.9);background:transparent;box-shadow:0 0 0 1px rgba(0,0,0,.35),0 2px 10px rgba(0,0,0,.4);touch-action:none;z-index:1;opacity:.4;transition:opacity .15s;}
.remote-ring.active, .remote-ring.holding {opacity:1;}
.remote-ring.active {background:rgba(10,132,255,.55);}
.remote-ring.holding {background:rgba(255,159,10,.65);}
.remote-menu-label {font-size:11px;color:#8e8e93;padding:6px 12px 2px;}
.remote-menu-sep {height:1px;background:rgba(255,255,255,.1);margin:4px 6px;}
.remote-stage .remote-menu-item .remote-menu-check {margin-left:auto;color:#0a84ff;}
.remote-pad-hint {position:absolute;left:0;right:0;bottom:8px;text-align:center;font-size:11px;color:rgba(255,255,255,.45);pointer-events:none;}
/* One slim row that scrolls sideways, above the phone's keyboard (the
   keys had grown to one full-width row each). */
.remote-keys {display:flex;flex-wrap:nowrap;align-items:center;gap:5px;padding:5px 8px;overflow-x:auto;scrollbar-width:none;background:rgba(28,28,30,.96);border-top:1px solid rgba(255,255,255,.08);}
.remote-keys::-webkit-scrollbar {display:none;}
/* The phone's row: one capsule of keys, paged sideways, and the keyboard's round button. */
.remote-keys.remote-keys-touch {position:relative;gap:8px;padding:8px 12px 12px;overflow:visible;background:#000;border-top:0;}
/* The Dock open: the row over its layer, so its button puts the Dock away again. */
.remote-keys.remote-keys-touch.over-dock {z-index:29;}
.remote-keys-box {flex:1;min-width:0;border-radius:999px;background:rgba(255,255,255,.1);overflow:hidden;}
.remote-keys-track {display:flex;height:44px;overflow-x:auto;scroll-snap-type:x mandatory;scrollbar-width:none;overscroll-behavior-x:contain;}
.remote-keys-track::-webkit-scrollbar {display:none;}
.remote-keys-page {flex:0 0 100%;display:flex;align-items:center;padding:0 4px;box-sizing:border-box;scroll-snap-align:start;}
.remote-stage .remote-keys-touch .remote-key {flex:1 1 0;min-width:0;height:34px;padding:0;border-radius:999px;background:transparent;color:rgba(255,255,255,.88);font:14px/1 -apple-system,system-ui,sans-serif;touch-action:manipulation;-webkit-user-select:none;user-select:none;}
.remote-stage .remote-keys-touch .remote-key.mod {font-size:16px;font-weight:600;}
.remote-stage .remote-keys-touch .remote-key.term {flex:1 1 auto;min-width:24px;padding:0 2px;font:13px/1 Menlo,monospace;}
/* A key moved onto a page (the Dock, the keyboard, the pencil…) keeps room for its icon. */
.remote-stage .remote-keys-touch .remote-key.tool {min-width:28px;}
/* ⇧ in the system face: Menlo's is a thin outline set low. */
.remote-key-mod {font:600 14px/1 -apple-system,system-ui,sans-serif;margin-right:1px;position:relative;top:-1px;}
/* Few keys: kept at the others' spacing from the left, not spread across the capsule. */
.remote-keys-page.few {justify-content:flex-start;}
.remote-stage .remote-keys-touch .remote-keys-page.few .remote-key {flex:0 0 44px;}
.remote-stage .remote-round.compose-btn.on, .remote-stage .remote-round.dock-btn.on {background:rgba(255,255,255,.24);}
.remote-stage .remote-keys-touch .remote-key:active {background:rgba(255,255,255,.18);}
.remote-stage .remote-keys-touch .remote-key.on {background:#0a84ff;color:#fff;}
.remote-keys-dots {position:absolute;left:12px;right:116px;bottom:3px;display:flex;justify-content:center;gap:5px;pointer-events:none;}
.remote-keys-dots span {width:4px;height:4px;border-radius:50%;background:rgba(255,255,255,.18);}
.remote-keys-dots span.on {background:rgba(255,255,255,.55);}
/* Room for every key (a tablet, a phone held sideways): one page, no dots. */
@media (min-width: 700px) {
  /* Every page at once: each takes room for its keys, and what is left is shared out. */
  .remote-keys-page {flex:1 1 auto;}
  .remote-stage .remote-keys-touch .remote-key {flex:1 1 auto;min-width:40px;}
  .remote-stage .remote-keys-touch .remote-key.term {padding:0 8px;}
  .remote-keys-track {overflow-x:hidden;}
  .remote-keys-dots {display:none;}
  .remote-keys.remote-keys-touch {padding-bottom:8px;}
}
.remote-stage .remote-round {flex:0 0 auto;width:44px;height:44px;margin:0;padding:0;display:inline-flex;align-items:center;justify-content:center;border:0;border-radius:50%;background:rgba(255,255,255,.1);color:rgba(255,255,255,.88);touch-action:manipulation;cursor:pointer;}
.remote-stage .remote-round:active {background:rgba(255,255,255,.2);}
.remote-stage .remote-key {display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;width:auto;min-width:36px;height:30px;padding:0 8px;margin:0;border-radius:7px;border:0;background:rgba(255,255,255,.12);color:#fff;font-size:13px;line-height:1;cursor:pointer;}
.remote-key.mod.on, .remote-key.tool.on {background:#0a84ff;}
.remote-clip {display:flex;gap:6px;padding:6px 8px;background:rgba(28,28,30,.96);border-top:1px solid rgba(255,255,255,.08);}
.remote-stage .remote-clip-btn {flex:1;display:inline-flex;align-items:center;justify-content:center;gap:6px;width:auto;height:36px;margin:0;padding:0 8px;border:0;border-radius:9px;background:rgba(255,255,255,.12);color:#fff;font-size:13px;cursor:pointer;white-space:nowrap;}
.remote-clip-text {width:100%;height:160px;box-sizing:border-box;font-size:14px;-webkit-user-select:text;user-select:text;}
.remote-compose {display:flex;align-items:flex-end;gap:8px;margin:0 12px 2px;padding:10px 10px 10px 16px;border-radius:22px;background:#1c1c1e;border:1px solid rgba(255,255,255,.12);}
.remote-compose-field {flex:1;min-width:0;min-height:32px;max-height:122px;box-sizing:border-box;padding:5px 0;border:0;background:transparent;color:#fff;font:16px/22px -apple-system,system-ui,sans-serif;resize:none;outline:none;-webkit-user-select:text;user-select:text;}
.remote-stage .remote-compose-send {flex:0 0 auto;width:32px;height:32px;margin:0;padding:0;display:inline-flex;align-items:center;justify-content:center;border:0;border-radius:50%;background:#fff;color:#000;cursor:pointer;}
.remote-stage .remote-compose-send .icon {font-weight:700;}
.remote-stage .remote-compose-send:disabled {opacity:.4;}
.remote-panel {background:rgba(28,28,30,.96);}
.remote-pages {display:flex;overflow-x:auto;scroll-snap-type:x mandatory;scrollbar-width:none;}
.remote-pages::-webkit-scrollbar {display:none;}
.remote-page-grid {flex:0 0 100%;scroll-snap-align:start;display:grid;grid-template-rows:repeat(4,46px);gap:1px;background:rgba(255,255,255,.08);}
.remote-page-grid.cols-3 {grid-template-columns:repeat(3,1fr);}
.remote-page-grid.cols-4 {grid-template-columns:repeat(4,1fr);}
.remote-page-grid.page-edit, .remote-page-grid.page-fn {grid-template-rows:repeat(3,61px);padding-bottom:2px;}
.remote-stage .remote-pkey {width:auto;height:auto;margin:0;padding:0;border:0;border-radius:0;background:#1c1c1e;color:#fff;font-size:15px;cursor:pointer;}
.remote-stage .remote-pkey:active {background:#3a3a3c;}
.remote-dots {display:flex;justify-content:center;gap:10px;padding:7px 0 5px;}
.remote-stage .remote-dots button {width:7px;height:7px;margin:0;padding:0;border:0;border-radius:50%;background:rgba(255,255,255,.3);cursor:pointer;}
.remote-stage .remote-dots button.on {background:#fff;}
.remote-stats {flex:0 0 auto;padding-left:6px;margin-left:auto;font-size:11px;color:#8e8e93;font-variant-numeric:tabular-nums;}
.remote-typing {position:absolute;left:-1000px;top:0;width:10px;height:10px;opacity:0;}
.remote-settings {position:absolute;right:8px;top:calc(100% + 6px);width:min(320px,calc(100vw - 16px));background:rgba(44,44,46,.98);border-radius:16px;padding:12px 14px;box-shadow:0 8px 30px rgba(0,0,0,.5);}
.remote-head {position:relative;z-index:2;}
.remote-menu {position:absolute;right:8px;top:calc(100% + 6px);min-width:200px;box-sizing:border-box;overflow-y:auto;-webkit-overflow-scrolling:touch;touch-action:pan-y;overscroll-behavior:contain;background:rgba(44,44,46,.98);border-radius:14px;padding:6px;box-shadow:0 8px 30px rgba(0,0,0,.5);display:flex;flex-direction:column;}
.remote-stage .remote-menu-item {display:flex;align-items:center;gap:10px;width:100%;margin:0;border:0;background:transparent;color:#fff;font-size:15px;text-align:left;padding:10px 12px;border-radius:9px;cursor:pointer;}
.remote-stage .remote-menu-item:active {background:rgba(255,255,255,.1);}
.remote-stage .remote-menu-item.disconnect {color:#ff6961;}
.remote-set-title {font-size:12px;color:#aaa;margin:8px 0 6px;}
.remote-seg {display:flex;gap:4px;background:rgba(255,255,255,.08);border-radius:10px;padding:3px;}
.remote-seg button {flex:1;border:0;border-radius:8px;padding:6px 0;background:transparent;color:#ddd;font-size:13px;cursor:pointer;}
.remote-seg button.on {background:#0a84ff;color:#fff;}
.remote-sizes {margin:2px 6px 4px;}
.remote-sizes button {font-size:12px;}
.remote-zoom {position:relative;display:flex;gap:4px;}
.remote-btn.size {width:auto;min-width:58px;padding:0 10px;font-size:12px;font-variant-numeric:tabular-nums;}
.remote-zoom .remote-menu {right:auto;left:50%;transform:translateX(-50%);min-width:140px;z-index:5;}
.remote-btn:disabled {opacity:.35;cursor:default;}
.remote-head-stats {align-self:center;margin-right:6px;}
.remote-apphead {display:flex;align-items:center;gap:6px;padding:4px 8px;}
/* A computer: every bar as the Remote home's (its height, back button, name at the left, buttons). */
.remote-stage:not(.touch) .remote-apphead {gap:8px;padding:10px 16px;background:rgba(0,0,0,.92);}
.remote-stage:not(.touch) .remote-apphead-title {text-align:left;font-size:18px;}
.remote-stage:not(.touch) .remote-apphead .remote-btn {width:34px;height:34px;border-radius:17px;background:rgba(255,255,255,.12);}
.remote-stage:not(.touch) .remote-apphead .remote-btn.size {width:auto;padding:0 12px;}
/* Back to the home: a round button, as the home's own back to the Macs. */
.remote-stage .remote-apphead-back {flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;margin:0;padding:0;border:0;border-radius:17px;background:rgba(255,255,255,.12);color:#fff;cursor:pointer;}
.remote-apphead-title {flex:1;min-width:0;text-align:center;font-size:15px;font-weight:600;color:#fff;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.remote-homebar {flex:0 0 auto;height:22px;display:flex;align-items:center;justify-content:center;touch-action:none;}
.remote-homebar span {width:120px;height:5px;border-radius:3px;background:rgba(255,255,255,.7);}
/* The app starting (moved here from the home, so it shows over an app too). */
.remote-home-launching {position:fixed;left:50%;bottom:calc(env(safe-area-inset-bottom) + 44px);transform:translateX(-50%);z-index:21;display:flex;align-items:center;gap:10px;max-width:calc(100% - 32px);box-sizing:border-box;padding:8px 8px 8px 12px;border-radius:24px;background:rgba(44,44,46,.96);box-shadow:0 6px 24px rgba(0,0,0,.45);color:#fff;font-size:14px;}
.remote-home-launching img {flex:0 0 auto;width:28px;height:28px;border-radius:7px;}
.remote-home-launching-text {min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.remote-stage .remote-home-launching-cancel {flex:0 0 auto;width:28px;height:28px;margin:0;padding:0;border:0;border-radius:14px;background:rgba(255,255,255,.14);color:#fff;display:flex;align-items:center;justify-content:center;cursor:pointer;}
/* Over an app or the whole screen: above the keys and the bar at the bottom, clear of the
   head, whose height changes with the desktops and windows rows. */
.remote-home-launching.over {bottom:calc(env(safe-area-inset-bottom) + 100px);}
.remote-desktop-head {padding-bottom:0;}
/* As wide as the back button, so the title stays centred. */
.remote-nav-stats {flex:0 0 auto;align-self:center;margin:0 2px;font-size:11px;color:#8e8e93;white-space:nowrap;}
.remote-desktop-head {padding-bottom:4px;}
.remote-card-menu-layer {position:absolute;inset:0;z-index:6;}
.remote-card-menu {position:absolute;width:220px;background:rgba(44,44,46,.98);border-radius:14px;padding:4px;box-shadow:0 10px 40px rgba(0,0,0,.6);}
.remote-stage .remote-card-menu button {display:block;width:100%;height:auto;margin:0;padding:12px;border:0;border-radius:10px;background:none;color:#fff;font-size:16px;text-align:left;cursor:pointer;}
.remote-stage .remote-card-menu button + button {border-top:1px solid rgba(255,255,255,.08);border-radius:0;}
.remote-stage .remote-card-menu .quit-app {color:#ff6961;}
.remote-menu-item.quit-app {color:#ff6961;}
.remote-switcher {position:absolute;inset:0;z-index:5;background:#0b0b0d;display:flex;flex-direction:column;justify-content:center;padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom);}
/* Room on both sides so the last card, the app just left, can sit in the middle. */
.remote-switcher-cards {display:flex;gap:14px;overflow-x:auto;scrollbar-width:none;padding:0 calc(50% - min(31vw, 150px));scroll-snap-type:x mandatory;}
.remote-switcher-cards::after {content:'';flex:0 0 1px;}
.remote-switcher-card {flex:0 0 min(62vw, 300px);scroll-snap-align:center;touch-action:pan-x;cursor:pointer;transition:opacity .15s;}
.remote-switcher.enter .remote-switcher-card {transform:scale(1.5);opacity:0;}
/* The app just left is already its picture, shrunk under the finger: it only settles. */
.remote-switcher.enter .remote-switcher-card.now {transform:scale(1.3);opacity:1;}
.remote-switcher.enter .remote-switcher-hint {opacity:0;}
.remote-switcher.settle .remote-switcher-card {transition:transform .3s cubic-bezier(.2,.8,.2,1), opacity .22s;}
.remote-switcher-hint {transition:opacity .3s;}
.remote-switcher-name {color:#fff;font-size:14px;margin:0 0 6px 4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.remote-switcher-card img {display:block;width:100%;aspect-ratio:3/5;object-fit:cover;object-position:top;border-radius:16px;background:#2c2c2e;}
/* A window wider than tall (not made the device's shape) whole, not a sliver of it. */
.remote-switcher-card img.wide {object-fit:contain;object-position:center;}
.remote-switcher-blank {width:100%;aspect-ratio:3/5;border-radius:16px;background:#2c2c2e;display:flex;align-items:center;justify-content:center;}
.remote-switcher-blank img {width:64px;height:64px;}
.remote-switcher-hint {margin-top:16px;text-align:center;color:#aaa;font-size:13px;}
.remote-area-stats {position:absolute;top:4px;left:6px;z-index:1;margin:0;padding:2px 6px;border-radius:6px;background:rgba(0,0,0,.55);color:#ddd;pointer-events:none;}
.remote-stage:not(.touch) .remote-area {order:2;}
.remote-stage:not(.touch) .remote-keys {order:3;}
.remote-stage:not(.touch) .remote-keys > :first-child {margin-left:auto;}
.remote-stage:not(.touch) .remote-keys > :last-child {margin-right:auto;}
.remote-stage:not(.touch) .remote-key:not(.mod) + .remote-key.mod, .remote-stage:not(.touch) .remote-key.mission, .remote-stage:not(.touch) .remote-key.space-right + .remote-key, .remote-stage:not(.touch) .remote-key.space-right + .remote-key + .remote-key + .remote-key {margin-left:12px;}
.remote-stage:not(.touch) .remote-clip {order:1;border-top:0;border-bottom:1px solid rgba(255,255,255,.08);}
@media (min-width: 800px){.remote-standin{max-width:min(828px,calc(100% - 32px));margin-left:auto;margin-right:auto;box-sizing:border-box;}.remote-note{max-width:min(828px,calc(100% - 32px));margin-left:auto;margin-right:auto;padding:0 16px;box-sizing:border-box;}}
</style>
