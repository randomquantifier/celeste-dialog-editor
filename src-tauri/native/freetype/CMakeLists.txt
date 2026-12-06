cmake_minimum_required(VERSION 3.16)
project(celeste_freetype C)
file(WRITE "${CMAKE_BINARY_DIR}/compiler.txt" "${CMAKE_C_COMPILER_ID} ${CMAKE_C_COMPILER_VERSION}")

if(WIN32 AND NOT MSVC)
  message(FATAL_ERROR "The Windows FreeType build requires MSVC")
endif()

set(BUILD_SHARED_LIBS OFF CACHE BOOL "Build the pinned static FreeType library" FORCE)
foreach(dependency ZLIB BZIP2 PNG HARFBUZZ BROTLI)
  set(FT_DISABLE_${dependency} ON CACHE BOOL "Disable optional FreeType dependency" FORCE)
endforeach()

add_subdirectory("${FREETYPE_SOURCE_DIR}" freetype EXCLUDE_FROM_ALL)
add_library(celeste_freetype STATIC bridge.c)
target_compile_features(celeste_freetype PRIVATE c_std_11)
target_link_libraries(celeste_freetype PRIVATE freetype)
set_target_properties(celeste_freetype freetype PROPERTIES
  ARCHIVE_OUTPUT_DIRECTORY_RELEASE "${CMAKE_BINARY_DIR}/lib")
