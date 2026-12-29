from PyInstaller.utils.hooks import collect_data_files, collect_dynamic_libs
a = Analysis(['engine.py'], pathex=[SPECPATH], hiddenimports=['asr', 'sounddevice'],
             datas=collect_data_files('faster_whisper'), binaries=collect_dynamic_libs('ctranslate2'),
             excludes=['av', 'nvidia', 'torch', 'tensorflow', 'transformers', 'matplotlib', 'PIL', 'scipy', 'pandas', 'cv2', 'tkinter', 'IPython', 'pytest', 'sympy'])
# CUDA libraries are fetched on first run, never bundled
a.binaries = [b for b in a.binaries if not any(k in b[0].lower() for k in ('cublas', 'nvrtc', 'cudnn_')) ]
exe = EXE(PYZ(a.pure), a.scripts, exclude_binaries=True, name='cue-engine', console=True, icon='../icon.ico')
COLLECT(exe, a.binaries, a.datas, name='cue-engine')
