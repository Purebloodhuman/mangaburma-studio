; Ensure any leftover Python ML sidecar (mango-engine.exe or legacy mangaburma-engine.exe)
; is terminated before NSIS overwrites or deletes files in resources\ml-engine-bin.

!macro NSIS_HOOK_PREINSTALL
  nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /F /T /IM mango-engine.exe'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /F /T /IM mangaburma-engine.exe'
  Pop $0
  Sleep 400
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /F /T /IM mango-engine.exe'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /F /T /IM mangaburma-engine.exe'
  Pop $0
  Sleep 400
!macroend
