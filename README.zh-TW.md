<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo/castpane-lockup-on-dark.svg">
    <img src="docs/assets/logo/castpane-lockup-primary.svg" alt="Castpane" width="420">
  </picture>
</p>

<h1 align="center">Castpane</h1>

<p align="center">
  <b>用手機或另一台電腦，看見並操作自己的 Mac。</b><br>
  Mac 上裝一個 App，另一邊用瀏覽器就好，不用再裝別的。
</p>

<p align="center">
  <a href="README.md">English</a> · 繁體中文
</p>

---

## 這是什麼

Castpane 讓你用手機或另一台電腦，看見並操作自己的 Mac。用瀏覽器打開就能用，
也可以加到手機主畫面當 App。Mac 上只要裝一個 App：
**Castpane.app**；手機或另一台電腦什麼都不用裝。

畫面用 Mac 自己的硬體 HEVC 或 H.264 編碼，再由瀏覽器的硬體解碼器播放，
最高可到 Mac 完整的 Retina 解析度（3840 × 2160 的像素量），所以不管是整個螢幕還是單一視窗，在手機上都清楚又即時。
畫面停止變化後，大約一秒內就會變得更清晰。你可以點按、捲動、打字，
還有專為小螢幕設計的觸控模式。

> [!WARNING]
> 登入 Castpane 帳號的人，可以用你的身分完全控制你的 Mac。請用強密碼，
> 開啟兩步驟登入或通行密鑰，對外開放前先讀 [docs/security.md](docs/security.md)。
> 已經在你 Mac 上、以你的帳號執行的其他程式，
> Castpane 擋不住。

<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/architecture-dark.png"><img src="docs/assets/architecture-light.png" alt="手機和電腦透過 Cloudflare Tunnel 或 Tailscale，以 HTTPS 和 WebSocket 連到 Castpane.app。App 裡有一個只聽 127.0.0.1 的 Node 伺服器負責登入，並經 host.sock 轉送到擷取核心；App 用 local.token 經 /api/local 和伺服器溝通。所有資料都放在 ~/Library/Application Support/Castpane。"></picture>
</p>

## 兩個部分

|                              | 是什麼                                                                                                                                                                    | 在哪裡                                 |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| **Castpane.app**（伺服器端） | 選單列 App。用 ScreenCaptureKit 擷取畫面、VideoToolbox 編碼，並送出你的點按和按鍵。它負責執行並守著網頁伺服器，也管理連線（Cloudflare 通道，或你為 Tailscale 填的網址）。 | [`mac/`](mac/) 和 [`server/`](server/) |
| **PWA**（用戶端）            | 用 Vue 和 Framework7 做的網頁 App：登入、遠端畫面、設定。          手機或電腦上任何新版的 Chrome、Edge、Safari 都能用。                                                   | [`web/`](web/)                         |

## 功能

<p align="center">
  <img src="docs/assets/anim/remote-home-dark.svg" width="250" alt="遠端：選一台 Mac，首頁把開著的 App 一個一張卡，左側是 Mac 的 Dock；點開 Notes 調成手機形狀；從左邊緣滑回首頁；所有 App 列出每個 App">
  <img src="docs/assets/anim/remote-switch-dark.svg" width="250" alt="遠端：底部橫條往旁邊滑切到下一個 App；往上滑時每個開著的 App 變成卡片；卡片往上滑就關掉 Mac 上那個視窗">
  <img src="docs/assets/anim/remote-dock-dark.svg" width="250" alt="遠端：首頁左側的 Mac Dock；按住一個 App 出現新增視窗、顯示所有視窗和結束；原本沒開的 Music 啟動並打開">
</p>
<p align="center">
  <img src="docs/assets/anim/remote-keys-dark.svg" width="250" alt="遠端：手機沒有的按鍵在 App 下方的膠囊裡，往旁邊滑換頁；叫出鍵盤時 Mac 上的視窗調成剩下空間的形狀">
  <img src="docs/assets/anim/remote-keyrow-dark.svg" width="250" alt="設定：自己排按鈕列，左邊一個、四頁、右邊兩個，存在帳號上，每台裝置都一樣">
  <img src="docs/assets/anim/remote-unlock-dark.svg" width="250" alt="遠端：Mac 鎖定時跳出小視窗輸入密碼，然後解鎖">
</p>
<p align="center">
  <img src="docs/assets/anim/remote-trust-dark.svg" width="250" alt="設定：驗證一次就信任這台裝置；信任的裝置：信任多久、哪些裝置">
</p>
<p align="center">
  <img src="docs/assets/anim/castpane-os-dark.svg" width="820" alt="電腦上的 CastpaneOS：Mac 的視窗變成瀏覽器裡一張桌面上的視窗，從 Dock 打開、拖動；最前面的那個是即時畫面">
</p>

- **把 Mac 的 App 當手機 App 用。**
  「遠端」分頁一打開就是 Mac 上開著的 App，一個 App 一張卡片；
  三個篩選可以看全部、只看桌面上的，或只看縮到 Dock 的，手機上一列兩張或一張。
  左側一直開著 Mac 的 Dock：Dock 上的 App（開著的旁邊有白點）、縮到 Dock 的視窗，
  以及放在 Dock 的資料夾、檔案和垃圾桶，點了用 Finder 打開（檔案就像在 Mac 上連按兩下，
  放在 Dock 的 App 或腳本會直接執行）；Dock 上的「Apps」或 Launchpad 會打開「所有 App」。卡片右上角標出有幾個視窗；長按卡片可以把視窗縮到 Dock 或關閉；
  有多個視窗的卡片點了會讓你選，清單最下面有「結束 App」和「強制結束」。App 藏起來不顯示的視窗不會出卡片。
- **所有 App。**
  「所有 App」像 Mac 的「應用程式」視窗，是蓋在首頁上的面板：最上面搜尋，
  下面一列是正在執行的 App，再來是每個 App；沒開的點了就會啟動，啟動時會提示，等它開出視窗就直接打開。
- **調成這台裝置的形狀。**
  點一個 App，它的視窗就填滿畫面；Mac
  上那個視窗會調成這台裝置的形狀，字和按鈕跟裝置自己的 App
  差不多大，直接用手指點，不用移動游標。縮不到那麼窄的 App 會盡量調整，維持它能有的寬度。
  這個 App 在視窗上跳出的確認框、表單、選單，以及它疊在這個範圍內的其他視窗，也會一起出現，超出視窗的部分會被裁掉；別的程式跳的對話框（例如權限詢問）不會出現。
  叫出鍵盤時，視窗會調成鍵盤上方剩下的形狀。離開時視窗會恢復原本的樣子。App
  的選單可以讓這個 App 以後都維持原本大小，或關掉調整；「**設定 › 系統 ›
  不調整視窗的 App**」會列出這些 App。
- **像手機一樣切換 App。**
  底部橫條往旁邊滑切到前一個或下一個用過的 App，往上滑叫出多工卡片（點一張打開，往上滑就在
  Mac 上關掉那個視窗，長按有更多），從左邊緣往右滑回首頁。
- **視窗、Dock 和結束 App。**
  App 的選單可以把視窗縮到 Dock、關閉視窗、像 ⌘Q 一樣結束 App（會先問；
  App 若在 Mac 上詢問而沒結束，會提示並可直接到整個螢幕回答），
  或直接強制結束（會先提醒沒存的內容不會保留）。Dock、黃色鈕、縮到 Dock 和結束 App，
  要這一版以後的 Mac App 才有；連到舊版的 Mac 只會出現其他功能。
- **也能看整個螢幕。**
  首頁最上面一個按鈕就能看整個顯示器，或並排看所有顯示器；顯示器列表在手機和平板上是上方一排，
  在電腦上是右側欄，可以收成邊緣的把手（或在「**設定 › 遠端**」設成平常收在邊緣、滑鼠移過去才滑出）。
  打開「**設定 › 遠端 › 整個螢幕列出所有視窗**」後，也會依桌面分組、附縮圖，
  列出各個桌面（Space）、全螢幕 App 和每個視窗。在別的桌面上的視窗，
  或 App 在背景關掉的視窗，會像點 Dock 圖示一樣叫出來；離開或換到別的視窗時，
  它會照原本的樣子收回去。
- **睡眠或鎖定也能連。** 連線時會叫醒 Mac 的螢幕，觀看期間保持開啟。
  鎖定的 Mac 會跳出小視窗要密碼，輸入後就解鎖；你離開，或手機斷網時，
  Mac 會再鎖回去。
- **為手機設計。** 三種觸控模式：點哪裡就按哪裡（直接）、觸控板，
  或拖著下方圓圈移動的游標，手指不會擋住指的地方（點圓圈是按一下，點兩下是連按兩下，
  點一下再按住拖是拖曳，按住不動是右鍵；圓圈可以拖到畫面外的黑色區域，游標停在畫面邊上）。可以雙指縮放，
  或在選單裡選大小；在 App 視窗裡點到輸入框時鍵盤會自動跳出，並把輸入框放大到看得見的位置（整個螢幕時不會自動跳出，按鍵盤鈕才出來，並放大到剛才點的地方）。
  手機沒有的按鍵放在一個可以左右滑的膠囊裡，共四頁：esc、⇧ ⌃ ⌥ ⌘ 和剪貼簿；
  刪除、home、end、上下翻頁；按鍵面板、指揮中心、切換桌面、return 和 ^C；方向鍵和 tab（平板一次放得下全部）。
  兩旁是圓形按鈕：左邊是 Mac 的 Dock（在整個螢幕時，點 App、資料夾、檔案或縮到 Dock 的視窗，都在整個螢幕上打開，跟在 Mac 上點 Dock 一樣），右邊一顆叫出或收起鍵盤、一顆打開輸入卡片。
  整排按鈕可以在「設定 › 遠端 › 按鈕列」自己安排，任何一顆都能放到任一頁或當圓鈕（左邊一顆、右邊兩顆），
  設定存在帳號上，每台裝置都一樣，在一台改了其他裝置會立刻跟著變。輸入卡片可以先打好多行字（含選字），按送出就打到 Mac 游標位置並按 Enter，像送出訊息一樣（多行是用貼上的，會取代 Mac 剪貼簿原本的內容）。
  另有取代鍵盤的按鍵面板（編輯鍵、Mac 快捷鍵、數字鍵、F1 到 F12）。
  手機和平板沒有底部分頁列：「遠端」右上的齒輪進設定，設定左上返回；電腦則是左側選單。
- **在電腦上也好用。** 觸控板雙指捏合、Ctrl 或 ⌘ 加滾輪，或頂部工具列的大小選項都能縮放畫面，
  放大後畫面會跟著游標移動；只用滾輪時還是捲動 Mac。使用 Windows 或 Linux 鍵盤時，Ctrl 等於 Mac 的 ⌘，
  Windows 鍵等於 ⌃，F5 重新整理；Ctrl+← →、Ctrl+Backspace、Home、End、Ctrl+Y 照 Windows 的習慣，按全螢幕鈕後 Chrome 和 Edge 也能把 Ctrl+W、Ctrl+T 等傳到 Mac。按鍵盤鈕會在畫面下方打開一排按鍵，就是手機按鈕列的同一批按鍵排成一列，瀏覽器自己留著的快捷鍵也能靠它送到 Mac。
- **CastpaneOS，一張放視窗的桌面。** 在遠端首頁上方按 CastpaneOS 按鈕。電腦上要瀏覽器視窗寬
  1024 以上才有，用觸控操作的平板也有。它把 Mac 的視窗變成網頁裡的視窗，Mac 的 Dock 在左側。拖
  標題列移動，從四邊四角調大小，App 允許的話 Mac 上的視窗也跟著調成同樣大小；紅黃綠按鈕分別是
  關閉、縮到 Dock、放大到整頁。最前面的視窗是即時畫面，其他視窗是畫面截圖，最靠前的四個大約每秒
  更新一次。在 Dock 的 App 上按右鍵（觸控則是長按）可以新增視窗，等於在 Mac 上按那個 App 的 ⌘N。
  用觸控打字時，視窗會鋪滿桌面並放大到輸入處，下方出現按鈕列。視窗的位置會按每台 Mac 記在這台
  裝置上。手機沒有 CastpaneOS：螢幕太小，放不下一張視窗桌面。
- **一個網頁 App 看多台 Mac。** 其他 Mac 用一次性的配對碼加入這台，
  就會出現在遠端頁裡這台的旁邊。它們不需要自己的網址或帳號，
  見 [docs/multi-mac.md](docs/multi-mac.md)。用自己的網域時，可以讓其中一台當備援：主要的 Mac 離線
  就由它接手，網址和登入都一樣，主要的 Mac 回來後自動交還。
- **剪貼簿雙向。** 把 Mac 的剪貼簿拷到手機，或一鍵把手機的貼到 Mac 游標的位置。
  密碼工具標為隱藏的內容不會傳出，每次使用都記在「活動」裡（透過直連用在加入這台的 Mac 時，
  記在那台的「活動」，這台的「活動」也依那台的回報記一筆，標出來自哪台 Mac；兩邊都不記內容）。
- **直連。** 經過通道時，每次點擊和每張畫面都要繞到 Cloudflare 的節點，可能很遠；
  所以網頁和 Mac 會試著直接連上對方（WebRTC，用公開的 STUN 找出穿過路由器的路），
  在 Cloudflare 節點很遠時，畫面、操作和 Mac 的回覆就走這條較短的路，加入這台的 Mac 也一樣。
  連不上時照舊由通道傳；中途斷掉時，網頁會經由通道重新連線，回到原本的視窗或螢幕，
  接下來兩分鐘不再試直連（從網頁解鎖的 Mac 這時會像離開時一樣重新上鎖，要再輸入一次密碼）。Mac 首頁和 CastpaneOS 的上方、以及畫面數字旁，
  會顯示往返時間和目前是直連還是中繼。在「**設定 › 遠端 › 直連**」可以選
  Cloudflare 與 Google 的 STUN、只用 Cloudflare，或關閉，只影響這台裝置，
  連線中改了會馬上重新連線生效；見 [docs/security.md](docs/security.md)。
- **畫面保持即時。** 每一格畫面顯示後都會回報；
  有幾格還沒顯示時（來回較慢時多容許幾格），Mac 就先跳過，所以網路慢的時候是格數變少，
  而不是畫面變舊。畫質和解析度預設「自動」：先依裝置挑（手機 1920），
  畫面來不及畫就降一格，順了再升回去。也可以自己選，30 或 60 fps 也是；
  位元率會隨畫面大小增加。
- **可靠的登入。** 密碼、通行密鑰（Face ID、Touch ID、Windows Hello）、
  兩步驟驗證碼和備用碼，以及從已登入的手機掃 QR code 登入。
  登入失敗會讓該位址被鎖得越來越久；
  設定裡看得到被試了什麼、從哪裡來。
- **操作前再確認一次。** 打開遠端畫面時，要再用你的通行密鑰，或再輸入一次密碼和驗證碼。
  這張通行證有效 8 小時，而且只限這次登入。隨身帶著的裝置可以設為信任，
  從最後一次使用算起 30 到 180 天內不必再確認。
- **一次只給一個人看。** 第二個頁面會接手第一個。
  Mac 的選單會顯示誰在看，也能立刻中斷。每次有人開始看，
  你會收到通知，寫明從哪裡連進來。
- **一個帳號和它的裝置。** 只有一個 Castpane 帳號，就是你用來連線的那個；每個已登入的裝置都能把它登出，
  也看得到信任、不用再驗證的裝置。
  從允許多個帳號的舊版升級時，伺服器啟動會刪掉一般成員帳號（Mac App 的「活動」看得到），
  有多個管理員帳號時，Mac App 會問你要保留哪一個，其餘刪除；想留著的話，升級前先備份 `~/Library/Application Support/Castpane/data/db`。
- **可安裝的 App。** 加到主畫面就是有通知的全螢幕 App。
  有新版本時會提示更新。
- 網頁 App 有**英文和繁體中文**。

## 實際畫面

<p align="center">
  <img src="docs/assets/shot-phone-remote.png" alt="手機上的遠端頁：這台 Mac、加入它的另一台 Mac，以及「加入另一台 Mac」" width="200">
  <img src="docs/assets/shot-phone-home.png" alt="手機上一台 Mac 的首頁：開著的 App 一張張卡片，左側是 Dock，上方是連線的往返時間" width="200">
  <img src="docs/assets/shot-phone-app.png" alt="手機上的一個 App，在 Mac 上調成手機形狀，下方是按鍵膠囊" width="200">
</p>

<p align="center"><img src="docs/assets/shot-desktop-home.png" alt="電腦瀏覽器裡一台 Mac 的首頁，上方有 CastpaneOS、所有 App 和整個螢幕" width="820"></p>
<p align="center"><img src="docs/assets/shot-desktop-stage.png" alt="電腦瀏覽器裡的整個螢幕，設定 › 遠端 › 整個螢幕列出所有視窗打開時，右側欄列出顯示器和桌面" width="820"></p>
<p align="center"><img src="docs/assets/shot-desktop-os.png" alt="電腦瀏覽器裡的 CastpaneOS：Notes、Mail 和 Calendar 是桌面上的視窗，左側是 Dock" width="820"></p>

Mac 上的設定精靈和設定視窗：

<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/shot-mac-role-dark.png"><img src="docs/assets/shot-mac-role-light.png" alt="設定精靈的第一步：選這台是你要連的 Mac，還是要放進另一台 Mac 的 Castpane" width="400"></picture>
  <picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/shot-mac-setup-dark.png"><img src="docs/assets/shot-mac-setup-light.png" alt="設定精靈的連線步驟：連線方式，旁邊是快速通道的網址和 QR code" width="400"></picture>
  <picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/shot-mac-activity-dark.png"><img src="docs/assets/shot-mac-activity-light.png" alt="設定的活動頁：誰登入、誰看了這台 Mac，以及時間" width="400"></picture>
</p>

這些圖都來自假資料：網頁 App 的由 `npm run shots` 產生，「Mac 螢幕」是腳本畫的；
Mac App 的來自除錯版的截圖功能，網址是編的。「功能」段的動畫也一樣，
是用假回應和假 Mac 視窗跑網頁 App 錄下來的。
沒有擷取任何真實螢幕。在 macOS 26 以上，
App 的面板和按鈕是 Liquid Glass 玻璃效果，截圖裡畫不出來。

## 需求

- **Mac：** macOS 14 以上，Apple 晶片或 Intel 都可以（各有一個 dmg）。
  Castpane 需要「螢幕錄製」和「輔助使用」權限；Dock 上的資料夾要從手機打開的話，
  可另外允許「檔案與檔案夾」。
- **編譯：** Command Line Tools（Swift 6）和 Node.js 22.18 以上。
- **觀看端：** 支援 WebCodecs 的瀏覽器（新版 Chrome、Edge、Safari 17 以上），
  而且要走 **HTTPS**。瀏覽器只在 HTTPS 上（或在 Mac 本機的 `127.0.0.1`）
  允許影像解碼、通行密鑰和安裝 App。

## 快速開始

在 Apple 晶片或 Intel 的 Mac 上，用 [Homebrew](https://brew.sh) 安裝：

```sh
brew install --cask xxxxDev/tap/castpane     # 之後 Castpane 會自己更新
```

或從 releases 頁下載 `Castpane-<版本>-arm64.dmg`（Intel 用 `-x86_64.dmg`），
把 Castpane 拖進「應用程式」再打開。之後 Castpane 會自己保持最新：
每天到 GitHub 檢查一次，你同意後就安裝新版。這個 App 沒有經過 Apple 公證，
所以下載的版本第一次打開要到 **系統設定 › 隱私權與安全性 › 強制打開**；
步驟和 Homebrew 方式省掉了什麼，見 [docs/setup.md](docs/setup.md#install)。

或從原始碼編譯（任何 Mac，Apple 晶片或 Intel 都可以）：

```sh
git clone https://github.com/xxxxDev/castpane.git castpane && cd castpane
npm run setup            # 安裝網頁工具和伺服器的套件
npm run build            # web/dist
mac/build-app.sh         # mac/build/Castpane.app，內含這台 Mac 的 Node、server/ 和 web/dist
open mac/build/Castpane.app
```

設定精靈會先問這台 Mac 的用途。選「你要連的這台」，接著會：

1. 建立你的 Castpane 帳號；
2. 要求「螢幕錄製」和「輔助使用」權限（開好第一個後，Castpane 會提議重新啟動），
   也可以一併允許 Dock 上的資料夾；
3. 問你怎麼連線：快速通道、自己的網域或 Tailscale；
4. 顯示網址和 QR code。在手機上打開、登入，
   再用 **分享 › 加入主畫面** 安裝 App。

**我們推薦 Tailscale。** 這樣手機和你的 Mac 會直接互相連線，
常常就在同一個網路裡，不必繞經別處的伺服器：畫面更順，反應也更快。
在家裡兩台 Mac 之間，經 Tailscale 來回一趟大約 3 ms，
經 Cloudflare 通道則大約 300 ms。只有你自己的裝置連得到，
而且 TLS 在你的 Mac 上終止。代價是每台裝置都要裝 Tailscale App，並在使用 Castpane 時保持連線。
Cloudflare 通道在手機上什麼都不用裝，比較在意這點時可以選它。

[docs/setup.md](docs/setup.md) 說明每種連線方式和它的取捨。

## 限制

Apple 開發者簽章和公證（release 改用專案自己的憑證簽名），
以及聲音。

## 文件

- [docs/setup.md](docs/setup.md)：安裝、權限、三種連線方式。
- [docs/multi-mac.md](docs/multi-mac.md)：一個網頁 App 看多台 Mac。
- [docs/security.md](docs/security.md)：Castpane 保證什麼、機密放在哪裡，
  以及擋不住什麼。
- [docs/protocol.md](docs/protocol.md)：遠端協定、App 的本機 API，
  以及程序之間的約定。
- [docs/development.md](docs/development.md)：專案結構、從原始碼執行、怎麼檢查改動。
- [mac/README.md](mac/README.md)：編譯 Mac App。
- [SECURITY.md](SECURITY.md)：如何回報安全漏洞。
- [CONTRIBUTING.md](CONTRIBUTING.md)：如何提出改動。
- [BRAND.md](BRAND.md)：標誌，不在 MIT 授權範圍內。

## 安全

登入 Castpane 帳號的人，可以用你的身分控制你的 Mac。安全模型和如何私下回報安全漏洞，
見 [SECURITY.md](SECURITY.md)。

## 參與貢獻

歡迎回報 bug，也歡迎專注於單一改動的 pull request。見 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 授權

程式碼以 [MIT License](LICENSE) 釋出。
Castpane 的標誌（本頁、App 和網頁圖示）不在此授權內，見 [BRAND.md](BRAND.md)。
`server/` 和 `web/` 源自一個 MIT 授權的 PWA 共同基底，其授權聲明保留在授權檔裡。
App 裡還附了其他軟體，各有自己的授權，見 [docs/third-party.md](docs/third-party.md)。

由 [V-AX](https://v-ax.com) 製作。
