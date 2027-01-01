// Langues de l'interface : français (texte d'origine du code), anglais britannique, chinois simplifié.
// Dans une page, tout texte ou attribut affiché qui figure ici est traduit, y compris ceux écrits ensuite par les
// scripts. Dans le processus principal : translate(texte, langue).
// {0} reprend un morceau du texte (traduit à son tour), {#0} un nombre.
(() => {
  'use strict';

  const TEXTS = [
    // fenêtre principale
    ['Capture', 'Screenshot', '截图'],
    ['Vidéo', 'Video', '录像'],
    ['Langue', 'Language', '语言'],
    ['Thème', 'Theme', '主题'],
    ['Auto', 'Auto', '自动'],
    ['Clair', 'Light', '浅色'],
    ['Sombre', 'Dark', '深色'],
    ['Fermer', 'Close', '关闭'],
    ['Écran', 'Screen', '屏幕'],
    ['Écran {#0}', 'Screen {0}', '屏幕 {0}'],
    ['Écran {#0} ({1})', 'Screen {0} ({1})', '屏幕 {0}（{1}）'],
    ['{0} — {#1} × {#2}', '{0} — {1} × {2}', '{0} — {1} × {2}'],
    ['{0} — {#1} × {#2} (principal)', '{0} — {1} × {2} (primary)', '{0} — {1} × {2}（主屏幕）'],
    ['Zone', 'Area', '区域'],
    ['Forme de la zone', 'Shape of the area', '区域形状'],
    ['Écran entier', 'Full screen', '全屏'],
    ['Rectangle', 'Rectangle', '矩形'],
    ['Libre', 'Freehand', '自由'],
    ['libre', 'any', '不限'],
    ['Taille', 'Size', '尺寸'],
    ['Largeur en pixels', 'Width in pixels', '宽度（像素）'],
    ['Hauteur en pixels', 'Height in pixels', '高度（像素）'],
    ['Aucune zone choisie', 'No area chosen', '尚未选择区域'],
    ['Choisir', 'Choose', '选择'],
    ['Modifier', 'Change', '修改'],
    ['Qualité', 'Quality', '画质'],
    ['Native', 'Native', '原始'],
    ['agrandie ({#0}p filmés)', 'upscaled ({0}p recorded)', '已放大（实际录制 {0}p）'],
    ['agrandie ({#0}p capturés)', 'upscaled ({0}p captured)', '已放大（实际截取 {0}p）'],
    ['La zone filmée fait {#0} × {#1} px : l’image sera agrandie.', 'The recorded area is {0} × {1} px: the picture will be upscaled.', '录制区域为 {0} × {1} 像素：画面将被放大。'],
    ['La zone capturée fait {#0} × {#1} px : l’image sera agrandie.', 'The captured area is {0} × {1} px: the picture will be upscaled.', '截图区域为 {0} × {1} 像素：图像将被放大。'],
    ['Son du PC', 'PC sound', '电脑声音'],
    ['Volume du son du PC', 'PC sound volume', '电脑声音音量'],
    ['Micro', 'Microphone', '麦克风'],
    ['Choix du micro', 'Choose a microphone', '选择麦克风'],
    ['Volume du micro', 'Microphone volume', '麦克风音量'],
    ['Micro par défaut', 'Default microphone', '默认麦克风'],
    ['Micro {#0}', 'Microphone {0}', '麦克风 {0}'],
    ['Webcam', 'Webcam', '摄像头'],
    ['Choix de la caméra', 'Choose a camera', '选择摄像头'],
    ['Caméra par défaut', 'Default camera', '默认摄像头'],
    ['Caméra {#0}', 'Camera {0}', '摄像头 {0}'],
    ['Forme de la webcam', 'Webcam shape', '摄像头画面形状'],
    ['Rond', 'Round', '圆形'],
    ['Miroir', 'Mirror', '镜像'],
    ['Glisser pour déplacer ; coin ou molette pour la taille', 'Drag to move; corner or mouse wheel to resize', '拖动可移动；拖角或滚动滚轮可调整大小'],
    ['Activé', 'On', '已开启'],
    ['Désactivé', 'Off', '已关闭'],
    ['Activée', 'On', '已开启'],
    ['Désactivée', 'Off', '已关闭'],
    ['Vitesse', 'Speed', '速度'],
    ['Facteur de vitesse', 'Speed factor', '速度倍数'],
    ['0,5', '0.5', '0.5'],
    ['autre', 'custom', '自定义'],
    ['Images/s', 'Frames/s', '帧率'],
    ['Images par seconde', 'Frames per second', '每秒帧数'],
    ['Capturer', 'Capture', '截图'],
    ['Démarrer', 'Start', '开始'],
    ['vibe codé par Raphaël Garivier en utilisant Claude Sonnet 5.6 (High et xHigh) de décembre 2026 à janvier 2027',
      'vibe coded by Raphaël Garivier using Claude Sonnet 5.6 (High and xHigh) from December 2026 to January 2027',
      '由 Raphaël Garivier 使用 Claude Sonnet 5.6（High 和 xHigh）于 2026 年 12 月至 2027 年 1 月进行氛围编程（vibe coding）制作'],
    ["Vibe codé : l'application, son installateur et son icône.", 'Vibe coded: the application, its installer and its icon.', '氛围编程完成：应用程序、安装程序和图标。'],
    ["Fait par Raphaël lui-même : seulement l'idée, les choix de design et les demandes de modification.",
      'Done by Raphaël personally: only the idea, the design choices and the change requests.',
      'Raphaël 本人完成的部分：仅创意、设计选择和修改要求。'],

    // enregistrement et résultat
    ['Enregistrement', 'Recording', '录制中'],
    ['Pause', 'Pause', '暂停'],
    ['Reprendre', 'Resume', '继续'],
    ['Arrêter', 'Stop', '停止'],
    ['Ouvrir le dossier', 'Open folder', '打开文件夹'],
    ['Nouvelle vidéo', 'New video', '新录像'],
    ['Supprimer', 'Delete', '删除'],
    ['Confirmer la suppression', 'Confirm deletion', '确认删除'],
    ['Enregistrer…', 'Save…', '保存…'],
    ['Enregistrement de la vidéo…', 'Saving the video…', '正在保存录像…'],
    ['Export… {#0} %', 'Exporting… {0}%', '正在导出… {0}%'],
    ['{#0} %', '{0}%', '{0}%'],
    ['Vidéo enregistrée', 'Video saved', '录像已保存'],
    ['La vidéo n’est pas encore enregistrée.', 'The video has not been saved yet.', '录像尚未保存。'],
    ['Export impossible : {0}', 'Export failed: {0}', '导出失败：{0}'],
    ['Export impossible', 'Export failed', '导出失败'],
    ['Thème non appliqué : {0}', 'Theme not applied: {0}', '主题未能应用：{0}'],

    // messages de la fenêtre principale
    ['Aucune webcam détectée.', 'No webcam found.', '未检测到摄像头。'],
    ['La webcam est déjà utilisée par une autre application.', 'The webcam is already in use by another application.', '摄像头正被其他应用程序使用。'],
    ['Accès à la webcam refusé (Paramètres Windows > Confidentialité > Caméra).', 'Webcam access denied (Windows Settings > Privacy > Camera).', '无法访问摄像头（Windows 设置 > 隐私 > 相机）。'],
    ['La webcam ne répond pas. Réessayez, ou relancez l’application.', 'The webcam is not responding. Try again, or restart the application.', '摄像头没有响应。请重试，或重新启动应用程序。'],
    ['Webcam indisponible : {0}', 'Webcam unavailable: {0}', '摄像头不可用：{0}'],
    ['Aucun micro détecté.', 'No microphone found.', '未检测到麦克风。'],
    ['Le micro est déjà utilisé par une autre application.', 'The microphone is already in use by another application.', '麦克风正被其他应用程序使用。'],
    ['Accès au micro refusé (Paramètres Windows > Confidentialité > Microphone).', 'Microphone access denied (Windows Settings > Privacy > Microphone).', '无法访问麦克风（Windows 设置 > 隐私 > 麦克风）。'],
    ['Le micro ne répond pas. Réessayez, ou relancez l’application.', 'The microphone is not responding. Try again, or restart the application.', '麦克风没有响应。请重试，或重新启动应用程序。'],
    ['Micro indisponible : {0}', 'Microphone unavailable: {0}', '麦克风不可用：{0}'],
    ['Indiquez la largeur et la hauteur, ou laissez les deux vides.', 'Enter both width and height, or leave both empty.', '请同时填写宽度和高度，或两项都留空。'],
    ['sans réponse', 'no response', '无响应'],
    ['arrêt', 'stop', '停止'],
    ['aucune piste audio', 'no audio track', '没有音频轨道'],
    ['Micro déconnecté : la suite de la vidéo sera sans micro.', 'Microphone disconnected: the rest of the video will have no microphone.', '麦克风已断开：录像的后续部分将没有麦克风声音。'],
    ['Micro déconnecté.', 'Microphone disconnected.', '麦克风已断开。'],
    ['Webcam déconnectée.', 'Webcam disconnected.', '摄像头已断开。'],
    ['Le son du PC n’est pas disponible ({0}).', 'PC sound is not available ({0}).', '电脑声音不可用（{0}）。'],
    ['Le son du PC n’est pas disponible.', 'PC sound is not available.', '电脑声音不可用。'],
    ['Impossible de recommencer : {0}', 'Cannot restart: {0}', '无法重新录制：{0}'],
    ['Photo enregistrée dans Images › Super Screen Recorder', 'Photo saved in Pictures › Super Screen Recorder', '照片已保存到 图片 › Super Screen Recorder'],
    ['La barre d’enregistrement s’est fermée : arrêtez la vidéo ici.', 'The recording bar closed: stop the video here.', '录制工具栏已关闭：请在此停止录像。'],
    ['Enregistrement interrompu : {0}', 'Recording interrupted: {0}', '录制中断：{0}'],
    ['La capture de l’écran s’est arrêtée.', 'Screen capture stopped.', '屏幕捕获已停止。'],
    ['Le son du PC s’est coupé : la suite de la vidéo sera sans ce son.', 'PC sound cut out: the rest of the video will not have it.', '电脑声音已中断：录像的后续部分将没有该声音。'],
    ['Arrêt impossible : {0}', 'Cannot stop: {0}', '无法停止：{0}'],
    ['La capture de l’écran ne répond pas. Réessayez, ou relancez l’application.', 'Screen capture is not responding. Try again, or restart the application.', '屏幕捕获没有响应。请重试，或重新启动应用程序。'],
    ['Erreur de l’enregistreur', 'Recorder error', '录制器错误'],
    ['L’enregistrement n’a pas démarré. Réessayez ; si cela continue, relancez l’application.', 'Recording did not start. Try again; if this keeps happening, restart the application.', '录制未能开始。请重试；如果问题持续，请重新启动应用程序。'],

    // barre d'enregistrement et pinceau
    ['Barre d’enregistrement', 'Recording bar', '录制工具栏'],
    ['Déplacer la barre', 'Move the bar', '移动工具栏'],
    ['Pinceau', 'Brush', '画笔'],
    ['Prendre une photo', 'Take a photo', '拍照'],
    ['Photo', 'Photo', '拍照'],
    ['Recommencer la vidéo', 'Restart the video', '重新录制'],
    ['Recommencer', 'Restart', '重新录制'],
    ['Pivoter la barre', 'Rotate the bar', '旋转工具栏'],
    ['Masquer la barre', 'Hide the bar', '隐藏工具栏'],
    ['Masquer la barre (Ctrl+Maj+F9 pour la réafficher)', 'Hide the bar (Ctrl+Shift+F9 to show it again)', '隐藏工具栏（按 Ctrl+Shift+F9 重新显示）'],
    ['Masquer indisponible (Ctrl+Maj+F9 ne pourrait pas la réafficher)', 'Hiding unavailable (Ctrl+Shift+F9 could not bring it back)', '无法隐藏（Ctrl+Shift+F9 将无法重新显示）'],
    ['Activer le micro', 'Turn the microphone on', '打开麦克风'],
    ['Couper le micro', 'Turn the microphone off', '关闭麦克风'],
    ['Activer le son du PC', 'Turn PC sound on', '打开电脑声音'],
    ['Couper le son du PC', 'Turn PC sound off', '关闭电脑声音'],
    ['Allumer la webcam', 'Turn the webcam on', '打开摄像头'],
    ['Éteindre la webcam', 'Turn the webcam off', '关闭摄像头'],
    ['Souris : les clics traversent le calque (Échap)', 'Mouse: clicks go through the drawing layer (Esc)', '鼠标：点击会穿过绘图层（Esc）'],
    ['Souris', 'Mouse', '鼠标'],
    ['Dessiner', 'Draw', '绘画'],
    ['Gomme', 'Eraser', '橡皮擦'],
    ['Gomme (Ctrl : efface le trait entier)', 'Eraser (Ctrl: erases the whole stroke)', '橡皮擦（按住 Ctrl：擦除整条线）'],
    ['Cercle chromatique', 'Colour wheel', '色轮'],
    ['Cercle chromatique : flèches pour choisir la couleur', 'Colour wheel: use the arrow keys to pick a colour', '色轮：用方向键选择颜色'],
    ['Bleu', 'Blue', '蓝色'],
    ['Rouge', 'Red', '红色'],
    ['Vert', 'Green', '绿色'],
    ['Blanc', 'White', '白色'],
    ['Noir', 'Black', '黑色'],
    ['Épaisseur', 'Thickness', '粗细'],
    ['Annuler', 'Undo', '撤销'],
    ['Annuler (Ctrl+Z)', 'Undo (Ctrl+Z)', '撤销（Ctrl+Z）'],
    ['Tout effacer', 'Clear all', '全部清除'],

    // choix de la zone
    ['Choix de la zone', 'Choose the area', '选择区域'],
    ['Valider', 'Confirm', '确认'],
    ['Entrée', 'Enter', '回车'],
    ['Échap', 'Esc', 'Esc'],
    ['Placez le cadre de {#0} × {#1} px (souris ou flèches)', 'Place the {0} × {1} px frame (mouse or arrow keys)', '放置 {0} × {1} 像素的框（鼠标或方向键）'],
    ['{0}, réduit à la taille de l’écran ({#1} × {#2} demandé)', '{0}, reduced to fit the screen ({1} × {2} requested)', '{0}，已缩小到屏幕大小（要求 {1} × {2}）'],
    ['Dessinez la zone à main levée', 'Draw the area freehand', '徒手画出区域'],
    ['Tracez un rectangle', 'Draw a rectangle', '画一个矩形'],
    ['{0} · Entrée : valider · Échap : annuler', '{0} · Enter: confirm · Esc: cancel', '{0} · 回车：确认 · Esc：取消'],
    ['Annuler|selection', 'Cancel', '取消'], // data-i18n="selection" : renoncer, pas défaire

    // retouche d'une capture
    ['Retouche de la capture', 'Edit the screenshot', '编辑截图'],
    ['Gomme : efface seulement les dessins (Ctrl : le trait entier)', 'Eraser: removes only your drawings (Ctrl: the whole stroke)', '橡皮擦：仅擦除所画内容（按住 Ctrl：整条擦除）'],
    ['Copier', 'Copy', '复制'],
    ['Enregistrer', 'Save', '保存'],
    ['Préparation…', 'Preparing…', '正在处理…'],
    ['Échec : {0}', 'Failed: {0}', '失败：{0}'],
    ['Copié dans le presse-papiers', 'Copied to the clipboard', '已复制到剪贴板'],
    ['Enregistré : {0}', 'Saved: {0}', '已保存：{0}'],
    ['Image illisible : {0}', 'Unreadable image: {0}', '无法读取图像：{0}'],

    // processus principal : boîtes de dialogue
    ['Un export est en cours.', 'An export is in progress.', '正在导出。'],
    ["Une vidéo n'est pas encore enregistrée.", 'A video has not been saved yet.', '有一段录像尚未保存。'],
    ['Quitter maintenant la supprime définitivement.', 'Quitting now deletes it permanently.', '现在退出将永久删除它。'],
    ['Quitter maintenant l’interrompt.', 'Quitting now interrupts it.', '现在退出将中断导出。'],
    ["Continuer l'export", 'Continue exporting', '继续导出'],
    ['Revenir', 'Go back', '返回'],
    ['Quitter et supprimer la vidéo', 'Quit and delete the video', '退出并删除录像'],
    ['Quitter', 'Quit', '退出'],
    ['L’application a rencontré un problème. La vidéo en cours est conservée.', 'The application ran into a problem. The current video has been kept.', '应用程序出现问题。当前录像已保留。'],
    ['Vous pouvez l’enregistrer en fichier brut (.webm) : tout l’écran, sans recadrage ni vitesse.', 'You can save it as a raw file (.webm): the whole screen, with no cropping or speed change.', '可将其保存为原始文件（.webm）：整个屏幕，不裁剪、不变速。'],
    ['Enregistrer le fichier brut…', 'Save the raw file…', '保存原始文件…'],
    ['Supprimer la vidéo', 'Delete the video', '删除录像'],
    ['Recommencer la vidéo ?', 'Restart the video?', '重新录制？'],
    ['La vidéo en cours sera supprimée définitivement.', 'The current video will be permanently deleted.', '当前录像将被永久删除。'],
    ['Continuer la vidéo', 'Keep recording', '继续录制'],
    ['Supprimer et recommencer', 'Delete and restart', '删除并重新录制'],
    ['Cette capture n’est ni enregistrée ni copiée.', 'This screenshot has been neither saved nor copied.', '此截图尚未保存或复制。'],
    ['La fermer maintenant la perd définitivement.', 'Closing it now loses it for good.', '现在关闭将永久丢失它。'],
    ['Fermer sans la garder', 'Close without keeping it', '关闭且不保留'],
    ['Enregistrer sous', 'Save as', '另存为'],
    ['Image PNG', 'PNG image', 'PNG 图片'],
    ['Vidéo brute', 'Raw video', '原始录像'],
    ['Vidéo WebM', 'WebM video', 'WebM 视频'],
    ['Vidéo MP4', 'MP4 video', 'MP4 视频'],
    ['Le fichier brut n’a pas pu être enregistré.', 'The raw file could not be saved.', '无法保存原始文件。'],
    ['La vidéo n’a pas pu être exportée en MP4.', 'The video could not be exported to MP4.', '无法将录像导出为 MP4。'],
    ['Elle est conservée. Vous pouvez aussi l’enregistrer en fichier brut (.webm) : tout l’écran, sans recadrage ni vitesse.', 'It has been kept. You can also save it as a raw file (.webm): the whole screen, with no cropping or speed change.', '录像已保留。也可将其保存为原始文件（.webm）：整个屏幕，不裁剪、不变速。'],
    ['Plus tard', 'Later', '稍后'],
    ['La vidéo est enregistrée, mais :', 'The video has been saved, but:', '录像已保存，但是：'],

    // erreurs venues du processus principal
    ['Thème inconnu', 'Unknown theme', '未知主题'],
    ['Écran introuvable', 'Screen not found', '找不到屏幕'],
    ['Capture de cet écran impossible', 'This screen cannot be captured', '无法捕获此屏幕'],
    ['La capture a rendu une image vide', 'The capture returned an empty image', '捕获得到的是空白图像'],
    ['Zone invalide', 'Invalid area', '区域无效'],
    ['Zone vide', 'Empty area', '区域为空'],
    ['Forme invalide', 'Invalid shape', '形状无效'],
    ['Taille invalide', 'Invalid size', '尺寸无效'],
    ['Pinceau indisponible : {0}', 'Brush unavailable: {0}', '画笔不可用：{0}'],
    ['Pinceau invalide', 'Invalid brush', '画笔无效'],
    ['Commande inconnue', 'Unknown command', '未知命令'],
    ['Valeur invalide', 'Invalid value', '数值无效'],
    ['État invalide', 'Invalid state', '状态无效'],
    ['Barre indisponible : {0}', 'Bar unavailable: {0}', '工具栏不可用：{0}'],
    ['Image PNG invalide', 'Invalid PNG image', 'PNG 图片无效'],
    ['Éditeur indisponible : {0}', 'Editor unavailable: {0}', '编辑器不可用：{0}'],
    ['Fichier inconnu', 'Unknown file', '未知文件'],
    ['Vidéo encodée mais non renommée, elle est ici : {0} ({1})', 'Video encoded but not renamed; it is here: {0} ({1})', '录像已编码但未能重命名，文件位于：{0} ({1})'],
    ['{0} — fichier brut enregistré : {1}', '{0} — raw file saved: {1}', '{0} — 原始文件已保存：{1}'],
    ['Un export est déjà en cours', 'An export is already in progress', '已有导出正在进行'],
    ["L'enregistrement est vide", 'The recording is empty', '录制内容为空'],
    ['Appel refusé : {0}', 'Call refused: {0}', '调用被拒绝：{0}'],
    ['Paramètre d\'export invalide : {0}', 'Invalid export setting: {0}', '导出参数无效：{0}'],
    ['Paramètre d\'export invalide : {0} est vide', 'Invalid export setting: {0} is empty', '导出参数无效：{0} 为空'],
    ["Paramètres d'export absents", 'Export settings are missing', '缺少导出参数'],
    ['ffmpeg introuvable ({0})', 'ffmpeg not found ({0})', '找不到 ffmpeg（{0}）'],
    ['Export interrompu', 'Export interrupted', '导出已中断'],
    ['ffmpeg a échoué sur la webcam : {0}', 'ffmpeg failed on the webcam: {0}', 'ffmpeg 处理摄像头画面失败：{0}'],
    ['ffmpeg a échoué ({0}) : {1}', 'ffmpeg failed ({0}): {1}', 'ffmpeg 运行失败（{0}）：{1}'],
    ['sans message', 'no message', '无提示信息'],
    ["L'enregistrement de l'écran est vide ou illisible", 'The screen recording is empty or unreadable', '屏幕录制内容为空或无法读取'],
    ["Aucun son n'a été enregistré.", 'No sound was recorded.', '没有录到任何声音。'],
    ["Aucune image de webcam n'a été enregistrée.", 'No webcam picture was recorded.', '没有录到摄像头画面。'],
    ['Enregistrement inconnu ou déjà supprimé', 'Unknown or already deleted recording', '录制内容不存在或已删除'],
    ['Piste inconnue', 'Unknown track', '未知轨道'],
    ['Morceau invalide', 'Invalid chunk', '数据块无效'],
    ['Écriture de l\'enregistrement impossible (disque plein ?) : {0}', 'Cannot write the recording (disk full?): {0}', '无法写入录制内容（磁盘已满？）：{0}'],
  ];

  const LANGS = ['fr', 'en', 'zh'];
  const HTML_LANG = { fr: 'fr', en: 'en-GB', zh: 'zh-CN' };

  const exact = new Map();
  const patterns = [];
  for (const [fr, en, zh] of TEXTS) {
    if (!/\{#?\d\}/.test(fr)) { exact.set(fr, { en, zh }); continue; }
    const order = [];
    const source = fr.split(/(\{#?\d\})/).map((part) => {
      const slot = /^\{(#?)(\d)\}$/.exec(part);
      if (!slot) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      order.push(Number(slot[2]));
      return slot[1] ? '(\\d+)' : '([\\s\\S]+?)';
    }).join('');
    patterns.push({ re: new RegExp(`^${source}$`), order, en, zh, weight: fr.replace(/\{#?\d\}/g, '').length });
  }
  patterns.sort((a, b) => b.weight - a.weight); // le motif le plus précis d'abord

  function translate(text, lang, context) {
    if (lang === 'fr' || !LANGS.includes(lang) || !text) return text;
    const [, before, core, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(String(text));
    if (!core) return text;
    const found = (context && exact.get(`${core}|${context}`)) || exact.get(core);
    if (found) return before + found[lang] + after;
    for (const p of patterns) {
      const match = p.re.exec(core);
      if (!match) continue;
      return before + p[lang].replace(/\{(\d)\}/g, (_, n) => translate(match[p.order.indexOf(Number(n)) + 1], lang)) + after;
    }
    // plusieurs messages réunis (détail d'une boîte de dialogue)
    return core.includes('\n') ? before + core.split('\n').map((line) => translate(line, lang)).join('\n') + after : text;
  }

  // Langue mémorisée, sinon celle du système (anglais pour toute langue autre que le français et le chinois).
  const pick = (saved, system) => (LANGS.includes(saved) ? saved
    : /^fr/i.test(system || '') ? 'fr' : /^zh/i.test(system || '') ? 'zh' : 'en');

  const common = { LANGS, TEXTS, translate, pick };
  if (typeof module !== 'undefined' && module.exports) { module.exports = common; return; }

  // ---------- Dans une page ----------

  const KEY = 'ssr.lang';
  const ATTRIBUTES = ['title', 'aria-label', 'placeholder'];
  // Le fichier du processus principal (choix dans l'application ou dans l'installateur) passe avant la mémoire des pages.
  let lang = pick(window.api?.savedLanguage || localStorage.getItem(KEY), navigator.language);
  const origins = new WeakMap(); // nœud ou élément → texte français et texte posé, par emplacement
  const listeners = [];

  function put(holder, slot, current, write) {
    let slots = origins.get(holder);
    if (!slots) origins.set(holder, slots = {});
    const known = slots[slot];
    // un texte différent de celui posé ici vient d'être écrit par la page : c'est le nouveau texte français
    const french = known && known.shown === current ? known.french : current;
    const shown = translate(french, lang, (holder.parentElement || holder).dataset.i18n);
    slots[slot] = { french, shown };
    if (shown !== current) write(shown);
  }

  const text = (node) => put(node, 'text', node.nodeValue, (v) => { node.nodeValue = v; });
  const attribute = (element, name) => {
    if (element.hasAttribute(name)) put(element, name, element.getAttribute(name), (v) => element.setAttribute(name, v));
  };

  function walk(node) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.parentNode && !['SCRIPT', 'STYLE'].includes(node.parentNode.nodeName)) text(node);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    for (const name of ATTRIBUTES) attribute(node, name);
    for (const child of node.childNodes) walk(child);
  }

  function apply() {
    document.documentElement.lang = HTML_LANG[lang];
    walk(document.documentElement);
  }

  function use(next) {
    if (!LANGS.includes(next) || next === lang) return;
    lang = next;
    apply();
    for (const listener of listeners) listener(lang);
  }

  new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'characterData') walk(record.target);
      else if (record.type === 'attributes') attribute(record.target, record.attributeName);
      else record.addedNodes.forEach(walk);
    }
  }).observe(document.documentElement, {
    subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRIBUTES,
  });
  apply();
  document.addEventListener('DOMContentLoaded', apply);
  // langue changée dans la fenêtre principale : les autres fenêtres suivent
  window.addEventListener('storage', (e) => { if (e.key === KEY) use(e.newValue); });

  window.I18n = {
    ...common,
    lang: () => lang,
    set(next) {
      if (!LANGS.includes(next)) return;
      localStorage.setItem(KEY, next);
      use(next);
    },
    onChange: (listener) => { listeners.push(listener); },
  };
})();
