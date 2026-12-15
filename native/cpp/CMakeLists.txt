cmake_minimum_required(VERSION 3.20)
project(artss_dj_dsp VERSION 1.0.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

add_library(artss_dsp STATIC
  engine/RealtimeAudioEngine.cpp
)

target_include_directories(artss_dsp PUBLIC ${CMAKE_CURRENT_SOURCE_DIR})
target_compile_options(artss_dsp PRIVATE -O3 -Wall -Wextra -Werror)

if(EMSCRIPTEN)
  add_executable(artss_dsp_wasm bridge/WasmAudioBridge.cpp)
  target_link_libraries(artss_dsp_wasm PRIVATE artss_dsp)
  set_target_properties(artss_dsp_wasm PROPERTIES
    LINK_FLAGS "-s EXPORTED_FUNCTIONS=['_artss_prepare','_artss_set_deck_play','_artss_set_deck_volume','_artss_set_crossfader','_artss_process_block','_artss_get_master_peak'] -s ALLOW_MEMORY_GROWTH=1"
  )
else()
  add_executable(artss_dsp_tests tests/DspEngineTests.cpp)
  target_link_libraries(artss_dsp_tests PRIVATE artss_dsp)
  enable_testing()
  add_test(NAME DspEngineTests COMMAND artss_dsp_tests)
endif()
