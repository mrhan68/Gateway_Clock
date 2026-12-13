cmake_minimum_required(VERSION 3.16)

# Firmware version reported in announce (DB column is VarChar(16): keep it short)
set(PROJECT_VER "2.2.1")
include($ENV{IDF_PATH}/tools/cmake/project.cmake)
project(smart_clock_gateway)
