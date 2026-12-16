cmake_minimum_required(VERSION 3.13)
project(zevsight-crash C)

add_library(zevsight-crash SHARED zevsight_crash.c)
target_compile_options(zevsight-crash PRIVATE -Wall -Wextra -O2 -fno-omit-frame-pointer)
target_link_libraries(zevsight-crash dl log)
# 16 KB pages (Android 15+)
target_link_options(zevsight-crash PRIVATE "-Wl,-z,max-page-size=16384")
