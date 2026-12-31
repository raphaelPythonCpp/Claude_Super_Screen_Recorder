; Installateur Windows (NSIS 3). Appelé par : python3 tools/construire.py --paquets
; Reçoit VERSION, SORTIE (fichier produit), LISTE (fichiers à installer et à retirer) et TAILLE_KO.
; Installation pour l'utilisateur seul, sans droits d'administrateur.
Unicode true
!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "x64.nsh"
!include "WinVer.nsh"
!include "FileFunc.nsh"

!define NOM "Super Screen Recorder"
!define PROGRAMME "${NOM}.exe"
!define CLE "Software\Microsoft\Windows\CurrentVersion\Uninstall\SuperScreenRecorder"

Name "${NOM}"
OutFile "${SORTIE}"
RequestExecutionLevel user
InstallDir "$LOCALAPPDATA\Programs\${NOM}"
InstallDirRegKey HKCU "${CLE}" "InstallLocation"
; Un fichier impossible à écrire arrête l'installation : jamais de version mélangée.
AllowSkipFiles off
SetCompressor /SOLID lzma
SetCompressorDictSize 64
ManifestDPIAware true

!define MUI_ICON "${__FILEDIR__}\icone.ico"
!define MUI_UNICON "${__FILEDIR__}\icone.ico"
!define MUI_FINISHPAGE_RUN "$INSTDIR\${PROGRAMME}"
!define MUI_WELCOMEPAGE_TITLE_3LINES
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "French"

VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=${LANG_FRENCH} "ProductName" "${NOM}"
VIAddVersionKey /LANG=${LANG_FRENCH} "FileDescription" "Installation de ${NOM}"
VIAddVersionKey /LANG=${LANG_FRENCH} "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=${LANG_FRENCH} "ProductVersion" "${VERSION}"
VIAddVersionKey /LANG=${LANG_FRENCH} "LegalCopyright" "Electron (MIT) et FFmpeg (GPL v3) inclus"

; Un programme en cours d'exécution ne peut pas être ouvert en écriture : demander de le fermer.
!macro VERIFIER_FERME FICHIER
  ${Do}
    ${IfNot} ${FileExists} "$INSTDIR\${FICHIER}"
      ${ExitDo}
    ${EndIf}
    ClearErrors
    FileOpen $0 "$INSTDIR\${FICHIER}" a
    ${IfNot} ${Errors}
      FileClose $0
      ${ExitDo}
    ${EndIf}
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Fermez ${NOM}, puis cliquez sur Réessayer." /SD IDCANCEL IDRETRY +2
    Abort
  ${Loop}
!macroend

Function .onInit
  ${IfNot} ${RunningX64}
  ${OrIfNot} ${AtLeastBuild} 19041
    MessageBox MB_ICONSTOP "${NOM} demande Windows 10 (version 2004 ou plus récente) en 64 bits." /SD IDOK
    Abort
  ${EndIf}
FunctionEnd

; La place est vérifiée avant de retirer quoi que ce soit : le double de la taille (copie temporaire comprise).
!macro VERIFIER_PLACE DOSSIER
  ${GetRoot} "${DOSSIER}" $1
  ${DriveSpace} "$1\" "/D=F /S=K" $2
  IntOp $3 ${TAILLE_KO} * 2
  ${If} $2 != ""
  ${AndIf} $2 L< $3
    MessageBox MB_ICONSTOP "Pas assez de place sur le disque $1 : il faut environ 1 Go libre." /SD IDOK
    Abort
  ${EndIf}
!macroend

Section
  !insertmacro VERIFIER_FERME "${PROGRAMME}"
  !insertmacro VERIFIER_FERME "resources\ffmpeg.exe"
  !insertmacro VERIFIER_PLACE "$INSTDIR"
  !insertmacro VERIFIER_PLACE "$TEMP"
  ; Mise à jour : retirer d'abord les fichiers de la version en place.
  ${If} ${FileExists} "$INSTDIR\Desinstaller.exe"
    ExecWait '"$INSTDIR\Desinstaller.exe" /S _?=$INSTDIR'
  ${EndIf}
  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\Desinstaller.exe"
  WriteRegStr HKCU "${CLE}" "DisplayName" "${NOM}"
  WriteRegStr HKCU "${CLE}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${CLE}" "Publisher" "raphaelPythonCpp"
  WriteRegStr HKCU "${CLE}" "DisplayIcon" "$INSTDIR\${PROGRAMME}"
  WriteRegStr HKCU "${CLE}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${CLE}" "UninstallString" '"$INSTDIR\Desinstaller.exe"'
  WriteRegStr HKCU "${CLE}" "QuietUninstallString" '"$INSTDIR\Desinstaller.exe" /S'
  WriteRegDWORD HKCU "${CLE}" "EstimatedSize" ${TAILLE_KO}
  WriteRegDWORD HKCU "${CLE}" "NoModify" 1
  WriteRegDWORD HKCU "${CLE}" "NoRepair" 1
  !define INSTALLER
  !include "${LISTE}"
  !undef INSTALLER
  SetOutPath "$INSTDIR"
  CreateShortcut "$SMPROGRAMS\${NOM}.lnk" "$INSTDIR\${PROGRAMME}"
  CreateShortcut "$DESKTOP\${NOM}.lnk" "$INSTDIR\${PROGRAMME}"
SectionEnd

; Ne retire que les fichiers installés (jamais un dossier entier) : rien d'autre n'est perdu.
Section "Uninstall"
  !insertmacro VERIFIER_FERME "${PROGRAMME}"
  !insertmacro VERIFIER_FERME "resources\ffmpeg.exe"
  !define RETIRER
  !include "${LISTE}"
  Delete "$INSTDIR\Desinstaller.exe"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\${NOM}.lnk"
  Delete "$DESKTOP\${NOM}.lnk"
  DeleteRegKey HKCU "${CLE}"
SectionEnd
