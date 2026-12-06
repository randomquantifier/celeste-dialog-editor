cmake_minimum_required(VERSION 3.16)
project(celeste_font_lab C)

set(FREETYPE_SOURCE_DIR "" CACHE PATH "Unpacked FreeType 2.14.3 release source")
if(NOT EXISTS "${FREETYPE_SOURCE_DIR}/include/freetype/freetype.h")
  message(FATAL_ERROR "Set FREETYPE_SOURCE_DIR to the unpacked FreeType 2.14.3 source")
endif()

set(BUILD_SHARED_LIBS OFF CACHE BOOL "Use the isolated static library" FORCE)
foreach(dep ZLIB BZIP2 PNG HARFBUZZ BROTLI)
  set(FT_DISABLE_${dep} ON CACHE BOOL "Disable optional FreeType dependency" FORCE)
endforeach()

add_subdirectory("${FREETYPE_SOURCE_DIR}" freetype EXCLUDE_FROM_ALL)
add_executable(ft-raster ft-raster.c)
target_compile_features(ft-raster PRIVATE c_std_11)
target_link_libraries(ft-raster PRIVATE freetype)
